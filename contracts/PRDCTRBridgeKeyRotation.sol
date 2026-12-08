// SPDX-License-Identifier: MIT
pragma solidity 0.8.36;

import './PRDCTRBridge.sol';

/**
 * @dev TEMPORARY implementation. Remove once the affected author's T2 key has been rotated.
 *
 * Inherits PRDCTRBridge unchanged and adds a single owner-only function to correct an author's T2 public key
 * that was registered with the wrong value. Intended use:
 *   1. upgradeToAndCall(this implementation, rotateAuthorT2Key(oldKey, newKey))  - upgrade and rotate atomically
 *   2. upgradeToAndCall(previous PRDCTRBridge implementation, '0x')              - restore the production code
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
   * @dev Replaces an author's T2 public key and releases the old key.
   * Works for current and removed authors, so a removed author can later be re-added with the corrected key.
   * Author id, T1 address, membership and active state are unchanged.
   *
   * @param oldT2PubKey T2 public key currently registered for the author.
   * @param newT2PubKey Replacement T2 public key. Must be non-zero and not registered to any author, past or present.
   */
  function rotateAuthorT2Key(bytes32 oldT2PubKey, bytes32 newT2PubKey) external onlyOwner {
    if (newT2PubKey == bytes32(0)) revert InvalidT2Key();

    uint256 id = t2PubKeyToId[oldT2PubKey];
    if (id == 0) revert NotAnAuthor();
    // Also rejects newT2PubKey == oldT2PubKey.
    if (t2PubKeyToId[newT2PubKey] != 0) revert T2KeyInUse(newT2PubKey);

    delete t2PubKeyToId[oldT2PubKey];
    t2PubKeyToId[newT2PubKey] = id;
    idToT2PubKey[id] = newT2PubKey;

    emit LogAuthorT2KeyRotated(id, oldT2PubKey, newT2PubKey);
  }
}
