import hre, { network } from 'hardhat';
import keyRotationConfig from '../key-rotation.config.js';
import {
  assertAddress,
  checkEnvMatchesNetwork,
  deployWithEstimatedGasAndFees,
  getBridgeArgs,
  getEnv,
  getEnvConfig,
  printBalances,
  sendWithEstimatedGasAndFees,
  validateBridgeConfig,
  verifyContract
} from './helper.js';

// TEMPORARY: deploys PRDCTRBridgeKeyRotation for the rotations in key-rotation.config.js and prints the owner
// transactions. With EXECUTE_ROTATION=true and the signer as bridge owner, it also sends and checks them.
// Remove with the contract.
//
// On dev/testnet the proxy runs TestPRDCTRBridge. PRDCTRBridgeKeyRotation adds no storage, so the proxy can move to it
// and back to the TestPRDCTRBridge implementation with storage intact; test-only functions are unavailable in between.

// keccak256('eip1967.proxy.implementation') - 1
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const IMMUTABLE_GETTERS = ['CHAINLINK_USDC_ETH_FEED', 'UNISWAP_V3_USDC_WETH_POOL', 'CHAINALYSIS_SANCTIONS', 'PRD', 'USDC', 'USDT', 'WETH'];
const BYTES32_REGEX = /^0x[0-9a-fA-F]{64}$/;
const ZERO_BYTES32_REGEX = /^0x0{64}$/;

function getRotations(env) {
  const rotations = keyRotationConfig[env];
  if (!Array.isArray(rotations) || rotations.length === 0) throw new Error(`No rotations configured for env "${env}" in key-rotation.config.js`);

  const parsed = rotations.map((entry, i) => {
    for (const field of ['oldT2PubKey', 'newT2PubKey']) {
      if (!BYTES32_REGEX.test(entry?.[field] ?? '') || ZERO_BYTES32_REGEX.test(entry[field])) {
        throw new Error(`${env}[${i}].${field} must be a non-zero 0x-prefixed bytes32.`);
      }
    }
    return { oldT2PubKey: entry.oldT2PubKey.toLowerCase(), newT2PubKey: entry.newT2PubKey.toLowerCase() };
  });

  for (const field of ['oldT2PubKey', 'newT2PubKey']) {
    const keys = parsed.map(r => r[field]);
    const duplicate = keys.find((key, i) => keys.indexOf(key) !== i);
    if (duplicate) throw new Error(`Duplicate ${field} for env "${env}": ${duplicate}`);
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

async function readImplementation(ethers, proxyAddress) {
  return ethers.getAddress(ethers.dataSlice(await ethers.provider.getStorage(proxyAddress, IMPLEMENTATION_SLOT), 12));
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

async function assertState(ethers, bridge, label, expectedImplementation, rotations, ids) {
  const implementation = await readImplementation(ethers, bridge.target);
  if (implementation !== expectedImplementation) throw new Error(`${label}: implementation is ${implementation}, expected ${expectedImplementation}`);

  const newKeys = new Set(rotations.map(r => r.newT2PubKey));
  for (const [i, { oldT2PubKey, newT2PubKey }] of rotations.entries()) {
    const id = ids[i];
    if ((await bridge.idToT2PubKey(id)).toLowerCase() !== newT2PubKey) throw new Error(`${label}: idToT2PubKey(${id}) is not ${newT2PubKey}`);
    if ((await bridge.t2PubKeyToId(newT2PubKey)) !== id) throw new Error(`${label}: t2PubKeyToId(${newT2PubKey}) is not ${id}`);
    // An old key reassigned within the batch is checked as a new key instead.
    if (!newKeys.has(oldT2PubKey) && (await bridge.t2PubKeyToId(oldT2PubKey)) !== 0n) throw new Error(`${label}: old key ${oldT2PubKey} is still registered`);
  }
  console.log(`${label}: implementation and keys OK`);
}

async function main() {
  const env = getEnv();
  const { ethers, networkName } = await network.create();

  checkEnvMatchesNetwork(env, networkName);
  validateBridgeConfig(env);

  const cfg = getEnvConfig(env);
  const proxyAddress = cfg.bridge;
  assertAddress('bridge', proxyAddress);
  const execute = process.env.EXECUTE_ROTATION === 'true';
  const rotations = getRotations(env);
  const oldKeys = rotations.map(r => r.oldT2PubKey);
  const newKeys = rotations.map(r => r.newT2PubKey);

  const bridgeArgs = getBridgeArgs(env);
  const bridge = await ethers.getContractAt('PRDCTRBridge', proxyAddress);
  const currentImplementation = await readImplementation(ethers, proxyAddress);
  const bridgeOwner = await bridge.owner();
  const [deployer] = await ethers.getSigners();

  // Pre-flight checks against live state, before spending gas on deployment.
  assertSameAddresses('Config vs live implementation', await readImmutables(ethers, currentImplementation), bridgeArgs);
  const ids = await Promise.all(oldKeys.map(key => bridge.t2PubKeyToId(key)));
  const unknownKeys = oldKeys.filter((_, i) => ids[i] === 0n);
  if (unknownKeys.length > 0) throw new Error(`Old T2 keys not registered: ${unknownKeys.join(', ')}`);
  if (execute && deployer.address.toLowerCase() !== bridgeOwner.toLowerCase()) {
    throw new Error(`EXECUTE_ROTATION requires the signer to be the bridge owner ${bridgeOwner}, got ${deployer.address}`);
  }

  const beforeBalance = await ethers.provider.getBalance(deployer.address);

  console.log(`Deployer: ${deployer.address}`);
  console.log(`Env: ${env}`);
  console.log(`Network: ${networkName}`);
  console.log(`Bridge proxy: ${proxyAddress}`);
  console.log(`Bridge owner: ${bridgeOwner}`);
  console.log(`Current implementation: ${currentImplementation}`);
  console.log(`Mode: ${execute ? 'deploy and execute' : 'deploy and print'}`);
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

  const Rotation = await ethers.getContractFactory('PRDCTRBridgeKeyRotation', deployer);
  const implementation = await deployWithEstimatedGasAndFees(ethers, Rotation, bridgeArgs);
  await implementation.waitForDeployment();
  const implementationAddress = await implementation.getAddress();

  assertSameAddresses('Rotation vs live implementation', await readImmutables(ethers, currentImplementation), await readImmutables(ethers, implementationAddress));

  await verifyContract(hre, implementationAddress, bridgeArgs, 'PRDCTRBridgeKeyRotation implementation');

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
  console.log(`\nOwner transactions (from ${bridgeOwner} to ${proxyAddress}, value 0):`);
  console.log(`\n1. Upgrade and rotate: upgradeToAndCall(${implementationAddress}, rotateAuthorT2Keys(oldKeys, newKeys))`);
  console.log(upgradeAndRotateData);
  console.log(`\n2. Upgrade back: upgradeToAndCall(${currentImplementation}, 0x)`);
  console.log(upgradeBackData);

  if (execute) {
    console.log('\nSending 1. Upgrade and rotate...');
    await (await sendWithEstimatedGasAndFees(ethers, deployer, { to: proxyAddress, data: upgradeAndRotateData })).wait();
    await assertState(ethers, bridge, 'After upgrade and rotate', implementationAddress, rotations, ids);

    console.log('\nSending 2. Upgrade back...');
    await (await sendWithEstimatedGasAndFees(ethers, deployer, { to: proxyAddress, data: upgradeBackData })).wait();
    await assertState(ethers, bridge, 'After upgrade back', currentImplementation, rotations, ids);
  }

  const afterBalance = await ethers.provider.getBalance(deployer.address);
  printBalances(ethers, beforeBalance, afterBalance);

  console.log(execute ? '\nDone. Keys rotated and implementation restored.' : '\nDone. No upgrade has been sent.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
