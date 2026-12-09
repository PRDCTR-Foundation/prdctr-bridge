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

  async function idOf(author) {
    return bridge.t1AddressToId(author.t1Address);
  }

  async function upgradeAndRotate(oldKeys, newKeys) {
    const data = rotationImpl.interface.encodeFunctionData('rotateAuthorT2Keys', [oldKeys, newKeys]);
    return bridge.upgradeToAndCall(rotationImpl.target, data);
  }

  async function upgradeAndRotateOne(author, newKey) {
    return upgradeAndRotate([author.t2PubKey], [newKey]);
  }

  async function expectKey(author, key) {
    const id = await idOf(author);
    expect(await bridge.idToT2PubKey(id)).to.equal(key);
    expect(await bridge.t2PubKeyToId(key)).to.equal(id);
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

      await expect(upgradeAndRotateOne(target, newKey)).to.emit(rotationBridge, 'LogAuthorT2KeyRotated').withArgs(id, target.t2PubKey, newKey);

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

    it('rotates several authors in one transaction', async () => {
      const rotated = [authors[1], authors[3], authors[5]];
      const ids = await Promise.all(rotated.map(idOf));
      const newKeys = rotated.map(() => randomBytes32());

      const tx = upgradeAndRotate(
        rotated.map(a => a.t2PubKey),
        newKeys
      );
      for (let i = 0; i < rotated.length; i++) {
        await expect(tx).to.emit(rotationBridge, 'LogAuthorT2KeyRotated').withArgs(ids[i], rotated[i].t2PubKey, newKeys[i]);
      }

      for (let i = 0; i < rotated.length; i++) {
        await expectKey(rotated[i], newKeys[i]);
        expect(await bridge.t2PubKeyToId(rotated[i].t2PubKey)).to.equal(0n);
      }
      // Authors outside the batch are untouched.
      await expectKey(authors[2], authors[2].t2PubKey);
      await expectKey(authors[4], authors[4].t2PubKey);
    });

    it('swaps keys between two authors in one batch', async () => {
      const [a, b] = [authors[1], authors[5]];
      await upgradeAndRotate([a.t2PubKey, b.t2PubKey], [b.t2PubKey, a.t2PubKey]);

      await expectKey(a, b.t2PubKey);
      await expectKey(b, a.t2PubKey);
    });

    it("moves one author's old key to another author in the same batch", async () => {
      const [a, b] = [authors[1], authors[5]];
      const newKeyForA = randomBytes32();
      await upgradeAndRotate([a.t2PubKey, b.t2PubKey], [newKeyForA, a.t2PubKey]);

      await expectKey(a, newKeyForA);
      await expectKey(b, a.t2PubKey);
      expect(await bridge.t2PubKeyToId(b.t2PubKey)).to.equal(0n);
    });

    it('pairs keys by index regardless of author order', async () => {
      const rotated = [authors[5], authors[1], authors[3]];
      const newKeys = rotated.map(() => randomBytes32());
      await upgradeAndRotate(
        rotated.map(a => a.t2PubKey),
        newKeys
      );

      for (let i = 0; i < rotated.length; i++) {
        await expectKey(rotated[i], newKeys[i]);
      }
    });

    it('rotates a removed author, who can then only be re-added with the new key', async () => {
      await removeAuthor(target, target.t2PubKey);
      const id = await bridge.t1AddressToId(target.t1Address);
      const newKey = randomBytes32();

      await upgradeAndRotateOne(target, newKey);
      expect(await bridge.isAuthor(id)).to.equal(false);

      await expect(addAuthor(target, target.t2PubKey)).to.be.revertedWithCustomError(bridge, 'CannotChangeT2Key').withArgs(newKey);
      await expect(addAuthor(target, newKey)).to.emit(bridge, 'LogAuthorAdded');
      expect(await bridge.isAuthor(id)).to.equal(true);
      expect(await bridge.idToT2PubKey(id)).to.equal(newKey);
    });

    it('requires the new key for removeAuthor after rotation', async () => {
      const newKey = randomBytes32();
      await upgradeAndRotateOne(target, newKey);

      await expect(removeAuthor(target, target.t2PubKey)).to.be.revertedWithCustomError(bridge, 'NotAnAuthor');
      await expect(removeAuthor(target, newKey)).to.emit(bridge, 'LogAuthorRemoved');
      expect(await bridge.isAuthor(await bridge.t1AddressToId(target.t1Address))).to.equal(false);
    });

    it('frees the old key for registration by another author', async () => {
      const oldKey = target.t2PubKey;
      await upgradeAndRotateOne(target, randomBytes32());

      await expect(addAuthor(prospectiveAuthor, oldKey)).to.emit(bridge, 'LogAuthorAdded');
      expect(await bridge.t2PubKeyToId(oldKey)).to.equal(await bridge.t1AddressToId(prospectiveAuthor.t1Address));
    });

    it('keeps the rotated author counting towards quorum', async () => {
      // authors[2] is one of the getConfirmations signers.
      await upgradeAndRotateOne(authors[2], randomBytes32());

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
      await expect(rotationBridge.connect(otherAccount).rotateAuthorT2Keys([target.t2PubKey], [randomBytes32()])).to.be.revertedWithCustomError(
        rotationBridge,
        'OwnableUnauthorizedAccount'
      );
    });

    it('rejects an empty batch', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([], [])).to.be.revertedWithCustomError(rotationBridge, 'MissingKeys');
    });

    it('rejects arrays of different lengths', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey], [randomBytes32(), randomBytes32()])).to.be.revertedWithCustomError(rotationBridge, 'MissingKeys');
      await expect(rotationBridge.rotateAuthorT2Keys([otherAuthor.t2PubKey, target.t2PubKey], [randomBytes32()])).to.be.revertedWithCustomError(rotationBridge, 'MissingKeys');
    });

    it('rejects an unknown old key', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([randomBytes32()], [randomBytes32()])).to.be.revertedWithCustomError(rotationBridge, 'NotAnAuthor');
    });

    it('rejects a zero old key', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([ethers.ZeroHash], [randomBytes32()])).to.be.revertedWithCustomError(rotationBridge, 'NotAnAuthor');
    });

    it('rejects the same old key twice', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey, target.t2PubKey], [randomBytes32(), randomBytes32()])).to.be.revertedWithCustomError(
        rotationBridge,
        'NotAnAuthor'
      );
    });

    it('rejects a zero new key', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey], [ethers.ZeroHash])).to.be.revertedWithCustomError(rotationBridge, 'InvalidT2Key');
    });

    it('rejects rotating to the current key', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey], [target.t2PubKey]))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(target.t2PubKey);
    });

    it('rejects the same new key for two authors', async () => {
      const key = randomBytes32();
      await expect(rotationBridge.rotateAuthorT2Keys([otherAuthor.t2PubKey, target.t2PubKey], [key, key]))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(key);
    });

    it('rejects the key of a current author outside the batch', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey], [otherAuthor.t2PubKey]))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(otherAuthor.t2PubKey);
    });

    it('rejects the key of a removed author outside the batch', async () => {
      await removeAuthor(otherAuthor, otherAuthor.t2PubKey);
      await expect(rotationBridge.rotateAuthorT2Keys([target.t2PubKey], [otherAuthor.t2PubKey]))
        .to.be.revertedWithCustomError(rotationBridge, 'T2KeyInUse')
        .withArgs(otherAuthor.t2PubKey);
    });

    it('reverts the whole batch when one entry is invalid', async () => {
      await expect(rotationBridge.rotateAuthorT2Keys([authors[1].t2PubKey, target.t2PubKey], [randomBytes32(), ethers.ZeroHash])).to.be.revertedWithCustomError(
        rotationBridge,
        'InvalidT2Key'
      );

      await expectKey(authors[1], authors[1].t2PubKey);
      await expectKey(target, target.t2PubKey);
    });
  });

  describe('bridge behaviour around the temporary implementation', function () {
    it('processes lifts while the temporary implementation is live', async () => {
      await upgradeAndRotateOne(target, randomBytes32());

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

      const id = await idOf(target);
      const newKey = randomBytes32();
      await upgradeAndRotateOne(target, newKey);

      await bridge.upgradeToAndCall(originalImpl, '0x');

      expect(await getImplementation()).to.equal(originalImpl);
      expect(await bridge.owner()).to.equal(owner.address);
      expect(await bridge.idToT2PubKey(id)).to.equal(newKey);
      expect(await bridge.t2PubKeyToId(newKey)).to.equal(id);
      expect(await bridge.t2PubKeyToId(target.t2PubKey)).to.equal(0n);
      expect(await token.balanceOf(bridge.target)).to.equal(amount);
      await expect(rotationBridge.rotateAuthorT2Keys([newKey], [randomBytes32()])).to.revert(ethers);
    });

    it('cannot change proxy state when called directly on the implementation', async () => {
      await expect(rotationImpl.rotateAuthorT2Keys([target.t2PubKey], [randomBytes32()])).to.be.revertedWithCustomError(rotationImpl, 'OwnableUnauthorizedAccount');
    });
  });

  describe('TestPRDCTRBridge proxy (dev/testnet)', function () {
    it('rotates and upgrades back with test-only storage and functions intact', async () => {
      const { bridge: testBridge, feed, pool, sanctions, prd, usdc, usdt, weth } = await deployFixture({ numAuthors: 6, contractName: 'TestPRDCTRBridge' });
      await testBridge.resetState(0, 0, []);
      expect(await testBridge.resetNonce()).to.equal(1n);

      const testImpl = ethers.getAddress(ethers.dataSlice(await ethers.provider.getStorage(testBridge.target, IMPLEMENTATION_SLOT), 12));
      const Rotation = await ethers.getContractFactory('PRDCTRBridgeKeyRotation');
      const impl = await Rotation.deploy(feed.target, pool.target, sanctions.target, prd.target, usdc.target, usdt.target, weth.target);
      const id = await testBridge.t1AddressToId(target.t1Address);
      const newKey = randomBytes32();

      await testBridge.upgradeToAndCall(impl.target, Rotation.interface.encodeFunctionData('rotateAuthorT2Keys', [[target.t2PubKey], [newKey]]));
      await testBridge.upgradeToAndCall(testImpl, '0x');

      expect(await testBridge.idToT2PubKey(id)).to.equal(newKey);
      expect(await testBridge.t2PubKeyToId(newKey)).to.equal(id);
      expect(await testBridge.t2PubKeyToId(target.t2PubKey)).to.equal(0n);
      expect(await testBridge.resetNonce()).to.equal(1n);
      await expect(testBridge.resetState(0, 0, []))
        .to.emit(testBridge, 'LogReset')
        .withArgs(2);
    });
  });
});
