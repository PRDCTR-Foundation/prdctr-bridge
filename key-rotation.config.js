// TEMPORARY: author T2 key rotations applied by deploy/deploy-bridge-key-rotation.js. Remove with that script.
//
// Each entry replaces oldT2PubKey (currently registered to an author, current or removed) with newT2PubKey.
// Entries are applied in one transaction, in this order; keys may move between authors listed here, including swaps.
const keyRotationConfig = {
  mainnet: [
    // { oldT2PubKey: '0x...', newT2PubKey: '0x...' }
  ],
  testnet: [],
  dev: []
};

export default keyRotationConfig;
