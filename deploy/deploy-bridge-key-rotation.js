import hre, { network } from 'hardhat';
import { assertAddress, checkEnvMatchesNetwork, getBridgeArgs, getEnv, getEnvConfig, printBalances, validateBridgeConfig, verifyContract } from './helper.js';

// TEMPORARY: deploys PRDCTRBridgeKeyRotation and prints the owner transactions. Remove with the contract.

// keccak256('eip1967.proxy.implementation') - 1
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const IMMUTABLE_GETTERS = ['CHAINLINK_USDC_ETH_FEED', 'UNISWAP_V3_USDC_WETH_POOL', 'CHAINALYSIS_SANCTIONS', 'PRD', 'USDC', 'USDT', 'WETH'];
const BYTES32_REGEX = /^0x[0-9a-fA-F]{64}$/;

function readKey(name) {
  const value = process.env[name];
  if (!value || !BYTES32_REGEX.test(value) || /^0x0{64}$/.test(value)) {
    throw new Error(`Missing or invalid ${name}. Expected a non-zero 0x-prefixed bytes32.`);
  }
  return value;
}

async function readImmutables(ethers, address) {
  const contract = await ethers.getContractAt('PRDCTRBridge', address);
  return Promise.all(IMMUTABLE_GETTERS.map(getter => contract[getter]()));
}

function assertSameAddresses(label, expected, actual) {
  IMMUTABLE_GETTERS.forEach((getter, i) => {
    if (expected[i].toLowerCase() !== actual[i].toLowerCase()) {
      throw new Error(`${label}: ${getter} mismatch. Expected ${expected[i]}, got ${actual[i]}`);
    }
  });
}

async function main() {
  const env = getEnv();
  const { ethers, networkName } = await network.create();

  // Test networks run TestPRDCTRBridge, which this contract does not extend; use resetAuthors there instead.
  if (env !== 'mainnet') {
    throw new Error('deploy-bridge-key-rotation.js is mainnet only.');
  }

  checkEnvMatchesNetwork(env, networkName);
  validateBridgeConfig(env);

  const proxyAddress = process.env.BRIDGE_ADDRESS ?? getEnvConfig(env).bridge;
  assertAddress('BRIDGE_ADDRESS', proxyAddress);
  const oldKey = readKey('OLD_T2_PUB_KEY');
  const newKey = readKey('NEW_T2_PUB_KEY');

  const bridgeArgs = getBridgeArgs(env);
  const bridge = await ethers.getContractAt('PRDCTRBridge', proxyAddress);
  const currentImplementation = ethers.getAddress(ethers.dataSlice(await ethers.provider.getStorage(proxyAddress, IMPLEMENTATION_SLOT), 12));

  // Pre-flight checks against live state, before spending gas on deployment.
  assertSameAddresses('Config vs live implementation', await readImmutables(ethers, currentImplementation), bridgeArgs);
  const authorId = await bridge.t2PubKeyToId(oldKey);
  if (authorId === 0n) throw new Error(`OLD_T2_PUB_KEY ${oldKey} is not registered`);
  const newKeyId = await bridge.t2PubKeyToId(newKey);
  if (newKeyId !== 0n) throw new Error(`NEW_T2_PUB_KEY ${newKey} is already registered to author ${newKeyId}`);
  const bridgeOwner = await bridge.owner();

  const [deployer] = await ethers.getSigners();
  const beforeBalance = await ethers.provider.getBalance(deployer.address);

  console.log(`Deployer: ${deployer.address}`);
  console.log(`Env: ${env}`);
  console.log(`Network: ${networkName}`);
  console.log(`Bridge proxy: ${proxyAddress}`);
  console.log(`Bridge owner: ${bridgeOwner}`);
  console.log(`Current implementation: ${currentImplementation}`);
  console.log(`Author id: ${authorId} (T1 ${await bridge.idToT1Address(authorId)}, active: ${await bridge.authorIsActive(authorId)})`);
  console.log(`Rotate T2 key: ${oldKey} -> ${newKey}`);
  console.log('Contract: PRDCTRBridgeKeyRotation');
  console.log('Deploying: implementation');

  const Rotation = await ethers.getContractFactory('PRDCTRBridgeKeyRotation');
  const implementation = await Rotation.deploy(...bridgeArgs);
  await implementation.waitForDeployment();
  const implementationAddress = await implementation.getAddress();

  assertSameAddresses('Rotation vs live implementation', await readImmutables(ethers, currentImplementation), await readImmutables(ethers, implementationAddress));

  await verifyContract(hre, implementationAddress, bridgeArgs, 'PRDCTRBridgeKeyRotation implementation');

  const afterBalance = await ethers.provider.getBalance(deployer.address);
  printBalances(ethers, beforeBalance, afterBalance);

  const rotateData = Rotation.interface.encodeFunctionData('rotateAuthorT2Key', [oldKey, newKey]);
  const upgradeAndRotateData = Rotation.interface.encodeFunctionData('upgradeToAndCall', [implementationAddress, rotateData]);
  const upgradeBackData = Rotation.interface.encodeFunctionData('upgradeToAndCall', [currentImplementation, '0x']);

  console.log(`\nPRDCTRBridgeKeyRotation implementation: ${implementationAddress}`);
  console.log(`\nOwner transactions (send from ${bridgeOwner} to ${proxyAddress}, value 0):`);
  console.log(`\n1. Upgrade and rotate: upgradeToAndCall(${implementationAddress}, rotateAuthorT2Key(${oldKey}, ${newKey}))`);
  console.log(upgradeAndRotateData);
  console.log(`\n2. Upgrade back: upgradeToAndCall(${currentImplementation}, 0x)`);
  console.log(upgradeBackData);
  console.log('\nDone. No upgrade has been sent.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
