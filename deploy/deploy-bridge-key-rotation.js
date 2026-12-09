import { readFile } from 'node:fs/promises';
import hre, { network } from 'hardhat';
import { assertAddress, checkEnvMatchesNetwork, getBridgeArgs, getEnv, getEnvConfig, printBalances, validateBridgeConfig, verifyContract } from './helper.js';

// TEMPORARY: deploys PRDCTRBridgeKeyRotation and prints the owner transactions. Remove with the contract.

// keccak256('eip1967.proxy.implementation') - 1
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const IMMUTABLE_GETTERS = ['CHAINLINK_USDC_ETH_FEED', 'UNISWAP_V3_USDC_WETH_POOL', 'CHAINALYSIS_SANCTIONS', 'PRD', 'USDC', 'USDT', 'WETH'];
const BYTES32_REGEX = /^0x[0-9a-fA-F]{64}$/;
const ZERO_BYTES32_REGEX = /^0x0{64}$/;

// ROTATIONS_FILE: JSON array of { "oldT2PubKey": "0x<bytes32>", "newT2PubKey": "0x<bytes32>" }, applied in file order.
async function readRotations() {
  const path = process.env.ROTATIONS_FILE;
  if (!path) throw new Error('Missing ROTATIONS_FILE.');

  const rotations = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(rotations) || rotations.length === 0) throw new Error('ROTATIONS_FILE must contain a non-empty array.');

  const parsed = rotations.map((entry, i) => {
    for (const field of ['oldT2PubKey', 'newT2PubKey']) {
      if (!BYTES32_REGEX.test(entry?.[field] ?? '') || ZERO_BYTES32_REGEX.test(entry[field])) {
        throw new Error(`rotations[${i}].${field} must be a non-zero 0x-prefixed bytes32.`);
      }
    }
    return { oldT2PubKey: entry.oldT2PubKey.toLowerCase(), newT2PubKey: entry.newT2PubKey.toLowerCase() };
  });

  for (const field of ['oldT2PubKey', 'newT2PubKey']) {
    const keys = parsed.map(r => r[field]);
    const duplicate = keys.find((key, i) => keys.indexOf(key) !== i);
    if (duplicate) throw new Error(`Duplicate ${field} in ROTATIONS_FILE: ${duplicate}`);
  }

  return parsed;
}

function describeRevert(iface, err) {
  try {
    const parsed = iface.parseError(err?.data);
    if (parsed) return `${parsed.name}(${parsed.args.join(', ')})`;
  } catch {}
  return err?.shortMessage ?? String(err);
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
  const rotations = await readRotations();
  const oldKeys = rotations.map(r => r.oldT2PubKey);
  const newKeys = rotations.map(r => r.newT2PubKey);

  const bridgeArgs = getBridgeArgs(env);
  const bridge = await ethers.getContractAt('PRDCTRBridge', proxyAddress);
  const currentImplementation = ethers.getAddress(ethers.dataSlice(await ethers.provider.getStorage(proxyAddress, IMPLEMENTATION_SLOT), 12));

  // Pre-flight checks against live state, before spending gas on deployment.
  assertSameAddresses('Config vs live implementation', await readImmutables(ethers, currentImplementation), bridgeArgs);
  const ids = await Promise.all(oldKeys.map(key => bridge.t2PubKeyToId(key)));
  const unknownKeys = oldKeys.filter((_, i) => ids[i] === 0n);
  if (unknownKeys.length > 0) throw new Error(`Old T2 keys not registered: ${unknownKeys.join(', ')}`);
  const bridgeOwner = await bridge.owner();

  const [deployer] = await ethers.getSigners();
  const beforeBalance = await ethers.provider.getBalance(deployer.address);

  console.log(`Deployer: ${deployer.address}`);
  console.log(`Env: ${env}`);
  console.log(`Network: ${networkName}`);
  console.log(`Bridge proxy: ${proxyAddress}`);
  console.log(`Bridge owner: ${bridgeOwner}`);
  console.log(`Current implementation: ${currentImplementation}`);
  console.log(`\nRotations (${rotations.length}):`);
  for (const [i, { oldT2PubKey, newT2PubKey }] of rotations.entries()) {
    const id = ids[i];
    const [t1Address, isAuthor, isActive] = await Promise.all([bridge.idToT1Address(id), bridge.isAuthor(id), bridge.authorIsActive(id)]);
    console.log(`  id ${id}: T1 ${t1Address}, author: ${isAuthor}, active: ${isActive}`);
    console.log(`    ${oldT2PubKey} -> ${newT2PubKey}`);
  }
  console.log('');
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

  const rotateData = Rotation.interface.encodeFunctionData('rotateAuthorT2Keys', [oldKeys, newKeys]);
  const upgradeAndRotateData = Rotation.interface.encodeFunctionData('upgradeToAndCall', [implementationAddress, rotateData]);
  const upgradeBackData = Rotation.interface.encodeFunctionData('upgradeToAndCall', [currentImplementation, '0x']);

  // Simulate the owner's first transaction against live state; this applies every contract check to the batch.
  try {
    await ethers.provider.call({ from: bridgeOwner, to: proxyAddress, data: upgradeAndRotateData });
  } catch (err) {
    throw new Error(`Simulated upgrade-and-rotate reverted: ${describeRevert(Rotation.interface, err)}`);
  }
  console.log('Simulated upgrade-and-rotate as the owner: OK');

  console.log(`\nPRDCTRBridgeKeyRotation implementation: ${implementationAddress}`);
  console.log(`\nOwner transactions (send from ${bridgeOwner} to ${proxyAddress}, value 0):`);
  console.log(`\n1. Upgrade and rotate: upgradeToAndCall(${implementationAddress}, rotateAuthorT2Keys(oldKeys, newKeys))`);
  console.log(upgradeAndRotateData);
  console.log(`\n2. Upgrade back: upgradeToAndCall(${currentImplementation}, 0x)`);
  console.log(upgradeBackData);
  console.log('\nDone. No upgrade has been sent.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
