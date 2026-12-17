import assert from 'node:assert/strict';
import { deployWithEstimatedGasAndFees, sendWithEstimatedGasAndFees } from '../../deploy/helper.js';

describe('Deployment gas and fee helpers', function () {
  const eip1559 = { gasPrice: 30n, maxFeePerGas: 50n, maxPriorityFeePerGas: 2n };
  const ethersWithFeeData = feeData => ({
    provider: { getFeeData: async () => feeData },
    formatUnits: value => String(value)
  });

  it('populates the gas limit and both EIP-1559 fees for contract deployment', async function () {
    const unsignedTransaction = { data: '0x6000' };
    const contract = {
      runner: {
        estimateGas: async transaction => {
          assert.deepEqual(transaction, unsignedTransaction);
          return 100000n;
        }
      },
      getDeployTransaction: async (...args) => {
        assert.deepEqual(args, ['constructor argument']);
        return unsignedTransaction;
      },
      deploy: async (...args) => {
        assert.deepEqual(args, ['constructor argument', { gasLimit: 120000n, maxFeePerGas: 50n, maxPriorityFeePerGas: 2n }]);
        return 'deployed';
      }
    };
    assert.equal(await deployWithEstimatedGasAndFees(ethersWithFeeData(eip1559), contract, ['constructor argument']), 'deployed');
  });

  it('preserves the recipient and calldata and estimates each owner transaction independently', async function () {
    const sent = [];
    const signer = {
      estimateGas: async tx => (tx.data === '0x01' ? 200000n : 30000n),
      sendTransaction: async tx => {
        sent.push(tx);
        return tx;
      }
    };
    const to = '0x0000000000000000000000000000000000000001';
    await sendWithEstimatedGasAndFees(ethersWithFeeData(eip1559), signer, { to, data: '0x01' });
    await sendWithEstimatedGasAndFees(ethersWithFeeData(eip1559), signer, { to, data: '0x02', value: 0n });
    assert.deepEqual(sent, [
      { to, data: '0x01', gasLimit: 240000n, maxFeePerGas: 50n, maxPriorityFeePerGas: 2n },
      { to, data: '0x02', value: 0n, gasLimit: 36000n, maxFeePerGas: 50n, maxPriorityFeePerGas: 2n }
    ]);
  });

  it('uses legacy gasPrice if EIP-1559 fee data is unavailable', async function () {
    const signer = { estimateGas: async () => 21000n, sendTransaction: async tx => tx };
    const tx = await sendWithEstimatedGasAndFees(ethersWithFeeData({ gasPrice: 10n }), signer, {});
    assert.deepEqual(tx, { gasLimit: 25200n, gasPrice: 10n });
  });

  it('fails without sending when fee data or gas estimation is unavailable', async function () {
    const sendTransaction = () => assert.fail('Unexpected send');
    await assert.rejects(sendWithEstimatedGasAndFees(ethersWithFeeData({}), { estimateGas: async () => 21000n, sendTransaction }, {}), /fee data/);
    await assert.rejects(
      sendWithEstimatedGasAndFees(
        ethersWithFeeData(eip1559),
        {
          estimateGas: async () => {
            throw new Error('estimate reverted');
          },
          sendTransaction
        },
        {}
      ),
      /estimate reverted/
    );
  });
});
