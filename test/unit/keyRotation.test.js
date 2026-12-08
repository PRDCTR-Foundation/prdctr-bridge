import { deployFixture, expect, getAccounts, getAuthors, getConfirmations, getEthers, getValidExpiry, init, nextT2TxId, randomBytes32, toAuthorAccount } from '../helper.js';

// keccak256('eip1967.proxy.implementation') - 1
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

describe('PRDCTRBridgeKeyRotation (temporary T2 key rotation)', function () {
  let ethers;
  let owner;
  let otherAccount;
  let bridge;
  let rotationBridge;
  let rotationImpl;
  let originalImpl;
  let token;
  let authors;
  let senderAuthor;
  let target;
  let otherAuthor;
  let prospectiveAuthor;

  async function getImplementation() {
    const raw = await ethers.provider.getStorage(bridge.target, IMPLEMENTATION_SLOT);
    return ethers.getAddress(ethers.dataSlice(raw, 12));
  }

  async function upgradeAndRotate(oldKey, newKey) {
    const data = rotationImpl.interface.encodeFunctionData('rotateAuthorT2Key', [oldKey, newKey]);
    return bridge.upgradeToAndCall(rotationImpl.target, data);
  }

  async function removeAuthor(author, t2PubKey) {
    const expiry = await getValidExpiry();
    const t2TxId = nextT2TxId();
    return bridge
      .connect(senderAuthor)
      .removeAuthor(t2PubKey, author.t1PubKey, expiry, t2TxId, await getConfirmations(bridge, 'removeAuthor', [t2PubKey, author.t1PubKey, expiry, t2TxId]));
  }

  async function addAuthor(author, t2PubKey) {
    const expiry = await getValidExpiry();
    const t2TxId = nextT2TxId();
    return bridge
      .connect(senderAuthor)
      .addAuthor(author.t1PubKey, t2PubKey, expiry, t2TxId, await getConfirmations(bridge, 'addAuthor', [author.t1PubKey, t2PubKey, expiry, t2TxId]));
  }

  beforeEach(async () => {
    await init({ numAuthors: 6 });
    ethers = getEthers();
    let prospective;
    [owner, otherAccount, prospective] = getAccounts();
    let fixture;
    ({ bridge, token, ...fixture } = await deployFixture({ numAuthors: 6 }));
    authors = getAuthors().slice(0, 6);
    senderAuthor = authors[0].account;
    // getConfirmations signs with authors[2..4], so authors[5] can be removed without losing quorum signers.
    target = authors[5];
    otherAuthor = authors[3];
    prospectiveAuthor = toAuthorAccount(prospective);

    originalImpl = await getImplementation();
    const { feed, pool, sanctions, prd, usdc, usdt, weth } = fixture;
    const Rotation = await ethers.getContractFactory('PRDCTRBridgeKeyRotation');
    rotationImpl = await Rotation.deploy(feed.target, pool.target, sanctions.target, prd.target, usdc.target, usdt.target, weth.target);
    await rotationImpl.waitForDeployment();
    rotationBridge = Rotation.attach(bridge.target);
  });

  describe('rotation', function () {
    it('upgrades and rotates atomically, cleaning up the old key and leaving the author otherwise unchanged', async () => {
      const id = await bridge.t2PubKeyToId(target.t2PubKey);
      const numActiveBefore = await bridge.numActiveAuthors();
      const isActiveBefore = await bridge.authorIsActive(id);
      const newKey = randomBytes32();

      await expect(upgradeAndRotate(target.t2PubKey, newKey)).to.emit(rotationBridge, 'LogAuthorT2KeyRotated').withArgs(id, target.t2PubKey, newKey);

      expect(await getImplementation()).to.equal(rotationImpl.target);
      expect(await bridge.idToT2PubKey(id)).to.equal(newKey);
      expect(await bridge.t2PubKeyToId(newKey)).to.equal(id);
      expect(await bridge.t2PubKeyToId(target.t2PubKey)).to.equal(0n);
      expect(await bridge.idToT1Address(id)).to.equal(target.t1Address);
      expect(await bridge.t1AddressToId(target.t1Address)).to.equal(id);
      expect(await bridge.isAuthor(id)).to.equal(true);
      expect(await bridge.authorIsActive(id)).to.equal(isActiveBefore);
      expect(await bridge.numActiveAuthors()).to.equal(numActiveBefore);
    });

    it('rotates a removed author, who can then only be re-added with the new key', async () => {
      await removeAuthor(target, target.t2PubKey);
      const id = await bridge.t1AddressToId(target.t1Address);
      const newKey = randomBytes32();

      await upgradeAndRotate(target.t2PubKey, newKey);
      expect(await bridge.isAuthor(id)).to.equal(false);

      await expect(addAuthor(target, target.t2PubKey)).to.be.revertedWithCustomError(bridge, 'CannotChangeT2Key').withArgs(newKey);
      await expect(addAuthor(target, newKey)).to.emit(bridge, 'LogAuthorAdded');
      expect(await bridge.isAuthor(id)).to.equal(true);
      expect(await bridge.idToT2PubKey(id)).to.equal(newKey);
    });

    it('requires the new key for removeAuthor after rotation', async () => {
      const newKey = randomBytes32();
      await upgradeAndRotate(target.t2PubKey, newKey);

      await expect(removeAuthor(target, target.t2PubKey)).to.be.revertedWithCustomError(bridge, 'NotAnAuthor');
      await expect(removeAuthor(target, newKey)).to.emit(bridge, 'LogAuthorRemoved');
      expect(await bridge.isAuthor(await bridge.t1AddressToId(target.t1Address))).to.equal(false);
    });

    it('frees the old key for registration by another author', async () => {
      const oldKey = target.t2PubKey;
      await upgradeAndRotate(oldKey, randomBytes32());

      await expect(addAuthor(prospectiveAuthor, oldKey)).to.emit(bridge, 'LogAuthorAdded');
      expect(await bridge.t2PubKeyToId(oldKey)).to.equal(await bridge.t1AddressToId(prospectiveAuthor.t1Address));
    });

    it('keeps the rotated author counting towards quorum', async () => {
      // authors[2] is one of the getConfirmations signers.
      await upgradeAndRotate(authors[2].t2PubKey, randomBytes32());

      const rootHash = randomBytes32();
      const expiry = await getValidExpiry();
      const t2TxId = nextT2TxId();
      await expect(bridge.connect(senderAuthor).publishRoot(rootHash, expiry, t2TxId, await getConfirmations(bridge, 'publishRoot', [rootHash, expiry, t2TxId]))).to.emit(
        bridge,
        'LogRootPublished'
      );
    });
  });

  describe('rejections', function () {
    beforeEach(async () => {
      await bridge.upgradeToAndCall(rotationImpl.target, '0x');
    });

    it('rejects a non-owner', async () => {
      await expect(rotationBridge.connect(otherAccount).rotateAuthorT2Key(target.t2PubKey, randomBytes32())).to.be.revertedWithCustomError(
        rotationBridge,
        'OwnableUnauthorizedAccount'
      );
    });

    it('rejects a zero new key', async () => {
      await expect(rotationBridge.rotateAuthorT2Key(target.t2PubKey, ethers.ZeroHash)).to.be.revertedWithCustomError(rotationBridge, 'InvalidT2Key');
    });

    it('rejects an unknown old key', async () => {
      await expect(rotationBridge.rotateAuthorT2Key(randomBytes32(), randomBytes32())).to.be.revertedWithCustomError(rotationBridge, 'NotAnAuthor');
    });

    it('rejects rotating to the same key', async () => {
      await expect(rotationBridge.rotateAuthorT2Key(target.t2PubKey, target.t2PubKey)).to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse').withArgs(target.t2PubKey);
    });

    it("rejects another current author's key", async () => {
      await expect(rotationBridge.rotateAuthorT2Key(target.t2PubKey, otherAuthor.t2PubKey))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(otherAuthor.t2PubKey);
    });

    it("rejects a removed author's key", async () => {
      await removeAuthor(otherAuthor, otherAuthor.t2PubKey);
      await expect(rotationBridge.rotateAuthorT2Key(target.t2PubKey, otherAuthor.t2PubKey))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(otherAuthor.t2PubKey);
    });
  });

  describe('bridge behaviour around the temporary implementation', function () {
    it('processes lifts while the temporary implementation is live', async () => {
      await upgradeAndRotate(target.t2PubKey, randomBytes32());

      const amount = 1_000n;
      const t2PubKey = randomBytes32();
      await token.approve(bridge.target, amount);
      const balanceBefore = await token.balanceOf(bridge.target);

      await expect(bridge.lift(token.target, t2PubKey, amount))
        .to.emit(bridge, 'LogLifted')
        .withArgs(token.target, t2PubKey, amount);
      expect(await token.balanceOf(bridge.target)).to.equal(balanceBefore + amount);
    });

    it('keeps the rotated state and funds after upgrading back, and removes the rotation function', async () => {
      const amount = 1_000n;
      await token.approve(bridge.target, amount);
      await bridge.lift(token.target, randomBytes32(), amount);

      const id = await bridge.t2PubKeyToId(target.t2PubKey);
      const newKey = randomBytes32();
      await upgradeAndRotate(target.t2PubKey, newKey);

      await bridge.upgradeToAndCall(originalImpl, '0x');

      expect(await getImplementation()).to.equal(originalImpl);
      expect(await bridge.owner()).to.equal(owner.address);
      expect(await bridge.idToT2PubKey(id)).to.equal(newKey);
      expect(await bridge.t2PubKeyToId(newKey)).to.equal(id);
      expect(await bridge.t2PubKeyToId(target.t2PubKey)).to.equal(0n);
      expect(await token.balanceOf(bridge.target)).to.equal(amount);
      await expect(rotationBridge.rotateAuthorT2Key(newKey, randomBytes32())).to.revert(ethers);
    });

    it('cannot change proxy state when called directly on the implementation', async () => {
      await expect(rotationImpl.rotateAuthorT2Key(target.t2PubKey, randomBytes32())).to.be.revertedWithCustomError(rotationImpl, 'OwnableUnauthorizedAccount');
    });
  });
});
