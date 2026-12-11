// SPDX-License-Identifier: MIT
pragma solidity 0.8.36;

import './PRDCTRBridge.sol';

/**
 * @dev TEMPORARY implementation. Remove once the affected authors' T2 keys have been rotated.
 *
 * Inherits PRDCTRBridge unchanged and adds a single owner-only function to correct author T2 public keys
 * that were registered with the wrong value. Intended use:
 *   1. upgradeToAndCall(this implementation, rotateAuthorT2Keys(oldKeys, newKeys))  - upgrade and rotate atomically
 *   2. upgradeToAndCall(previous PRDCTRBridge implementation, '0x')                 - restore the production code
 *
 * MUST NOT declare storage variables, so the proxy storage layout is identical to PRDCTRBridge and the upgrade back
 * is safe. Constructor arguments MUST match the live implementation, as they are baked into this bytecode.
 */
contract PRDCTRBridgeKeyRotation is PRDCTRBridge {
  event LogAuthorT2KeyRotated(uint256 indexed id, bytes32 indexed oldT2PubKey, bytes32 indexed newT2PubKey);

  constructor(
    address feed,
    address pool,
    address sanctions,
    address prd,
    address usdc,
    address usdt,
    address weth
  ) PRDCTRBridge(feed, pool, sanctions, prd, usdc, usdt, weth) {}

  /**
   * @dev Replaces the T2 public keys of the given authors in one transaction and releases their old keys.
   * oldT2PubKeys[i] is replaced by newT2PubKeys[i]; order is otherwise free.
   * Works for current and removed authors, so a removed author can later be re-added with the corrected key.
   * Author ids, T1 addresses, membership and active state are unchanged. Reverts as a whole if any entry is invalid.
   *
   * All old keys in the batch are released before any new key is assigned, so keys can move between authors in the
   * same batch (for example a swap). A new key still registered to an author outside the batch is rejected.
   *
   * @param oldT2PubKeys T2 public keys currently registered to the authors to rotate. Each must be registered and
   * appear once.
   * @param newT2PubKeys Replacement T2 public keys, matched by index. Each must be non-zero, differ from the key it
   * replaces and be unique.
   */
  function rotateAuthorT2Keys(bytes32[] calldata oldT2PubKeys, bytes32[] calldata newT2PubKeys) external onlyOwner {
    uint256 count = oldT2PubKeys.length;
    if (count == 0 || count != newT2PubKeys.length) revert MissingKeys();

    uint256[] memory ids = new uint256[](count);

    for (uint256 i; i < count; ++i) {
      bytes32 oldT2PubKey = oldT2PubKeys[i];
      // Also rejects a zero key and an old key repeated in the batch, whose mapping an earlier entry has deleted.
      uint256 id = t2PubKeyToId[oldT2PubKey];
      if (id == 0) revert NotAnAuthor();
      if (newT2PubKeys[i] == oldT2PubKey) revert T2KeyInUse(oldT2PubKey);

      ids[i] = id;
      delete t2PubKeyToId[oldT2PubKey];
    }

    for (uint256 i; i < count; ++i) {
      bytes32 newT2PubKey = newT2PubKeys[i];
      if (newT2PubKey == bytes32(0)) revert InvalidT2Key();
      if (t2PubKeyToId[newT2PubKey] != 0) revert T2KeyInUse(newT2PubKey);

      uint256 id = ids[i];
      t2PubKeyToId[newT2PubKey] = id;
      idToT2PubKey[id] = newT2PubKey;

      emit LogAuthorT2KeyRotated(id, oldT2PubKeys[i], newT2PubKey);
    }
  }
}
