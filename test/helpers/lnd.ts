import BitcoinJsonRpc from 'bitcoin-json-rpc';
import { LndConfig } from './constants';
import createLndRpc, { LnRpc, WalletUnlockerRpc } from '@radar/lnrpc';

export async function setupLND(
  rpc: BitcoinJsonRpc,
  lndConfig: LndConfig
): Promise<{ lnd: LnRpc & WalletUnlockerRpc; lndNodeID: string }> {
  const lnd = await createLndRpc(lndConfig);
  const { address: lndAddress } = await lnd.newAddress();
  await rpc.sendToAddress(lndAddress, '1');
  await rpc.generateToAddress(1, await rpc.getNewAddress());
  const { identityPubkey: lndNodeID } = await lnd.getInfo();
  console.info({ lndNodeID });
  return { lnd, lndNodeID };
}
