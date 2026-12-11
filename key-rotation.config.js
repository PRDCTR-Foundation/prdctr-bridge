// TEMPORARY: author T2 key rotations applied by deploy/deploy-bridge-key-rotation.js. Remove with that script.
//
// Each entry replaces oldT2PubKey (currently registered to an author, current or removed) with newT2PubKey.
// Entries are applied in one transaction, in this order; keys may move between authors listed here, including swaps.
const keyRotationConfig = {
  mainnet: [
    { oldT2PubKey: '0x546b4559d91c7c28f96c186f836c0e40a762604817b15a376cfd20b9e9d18436', newT2PubKey: '0x3ca91b9516ff1dcae051ff5435a3a3d14c7c2752b8f7572eeb06732dd14c1a6e' },
    { oldT2PubKey: '0x4acdb77de3e60c034ff3015809934596ac52ec56fb634a4f1c6bec9db9e9940d', newT2PubKey: '0xde5071a577a2bcc29fc127454417e9c6b8996fb02fe87bf3cddc32c8244e2150' },
    { oldT2PubKey: '0x4ad9a47542c3516c789c65eafa8fab95fc096bfe62b5fa4ed2badaae322f5823', newT2PubKey: '0x527048483fc7a9284dae652da089c8a5f1f6eb478d78a42c6fc2478fdb75c566' },
    { oldT2PubKey: '0x3c9ded6d4b011e97c5767d7017dd720417682387a8f2510a986acc4cb5902902', newT2PubKey: '0x747545faa10461734b8c3573be27dfe1b41598df9a4f288d3dba8664f4048705' },
    { oldT2PubKey: '0xe65ba7f6f9f09e582e13f3e566eddff9fffaae7252ce4c4ffa5eeb28d3801d7b', newT2PubKey: '0x2c00d6344fe21b09f4ef2299c3311531e64e7b341821382a9eb4029ba00daa76' }
  ],
  testnet: [
    { oldT2PubKey: '0x1ed9ea9808b2077169fa554f2084582a63a12cf3b7ac51952677ac60f960846f', newT2PubKey: '0x12f1b8865a4ae30b41b37bc32ffdfcb9fb533f6d23bc83df3d46617bd7e5231d' },
    { oldT2PubKey: '0xd64ae61b6621c48bc782b8983d666a30619bc8334a65b4323ba0036fc6e04278', newT2PubKey: '0x70c486a5453218fd491f3c1708e42a4f5616ad5a2aecaa8a8f5c22cb71564e0c' },
    { oldT2PubKey: '0xd8bea8fb05df6e07d27574f7e6890ec97182bd187167757f05573a866b4ceb0f', newT2PubKey: '0x862b17d13c612140c7bd05592b307ee910b3e535e55c4ceed5498a0e3c9db307' },
    { oldT2PubKey: '0xc4a51e4fe4065c6c95891c0fbb33ca1249deb922121a423dffbd7a01b03e7053', newT2PubKey: '0x3e96d9fe269917236c07346878abc0771903eb067113693f0a5fd55cc4212243' },
    { oldT2PubKey: '0xc88510affc6377d814686c2b6f865125205c7108ae7a80bc94d74d99c8f97e39', newT2PubKey: '0x805d780900f281567adcca5c91f6296fb3ecc693ddc2ea493fd4ce1015e59944' }
  ],
  dev: []
};

export default keyRotationConfig;
