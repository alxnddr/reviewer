import { app, ipcMain, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as z from "zod";
import type { IpcChannelName, IpcRequest, IpcResponse } from "../shared/ipc";
import { IPC_SCHEMAS } from "../shared/ipc-schemas";

type ChannelSchemas = {
  [Channel in IpcChannelName]: {
    request: z.ZodType<IpcRequest<Channel>>;
    response: z.ZodType<IpcResponse<Channel>>;
  };
};
const SCHEMAS: ChannelSchemas = IPC_SCHEMAS;

function trustedSenderPrefixes(): readonly string[] {
  // Unpackaged only: packaged, an env var could name a page allowed to invoke every channel.
  const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
  const bundle = pathToFileURL(join(__dirname, "../renderer/")).href;
  return devUrl === undefined ? [bundle] : [devUrl, bundle];
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (frame === null || frame !== event.sender.mainFrame) {
    return false;
  }
  return trustedSenderPrefixes().some((prefix) => frame.url.startsWith(prefix));
}

export function registerIpcHandler<Channel extends IpcChannelName>(
  channel: Channel,
  handle: (request: IpcRequest<Channel>) => Promise<IpcResponse<Channel>> | IpcResponse<Channel>,
): void {
  const schemas = SCHEMAS[channel];
  ipcMain.handle(channel, async (event, rawRequest: unknown) => {
    if (!isTrustedSender(event)) {
      console.error(
        `IPC ${channel} rejected: unexpected sender ${event.senderFrame?.url ?? "<no frame>"}`,
      );
      throw new Error(`IPC ${channel} rejected an untrusted sender`);
    }
    const request = schemas.request.parse(rawRequest);
    return schemas.response.parse(await handle(request));
  });
}
