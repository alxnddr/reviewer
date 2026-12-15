import { IpcChannel } from "../shared/ipc";
import { withStoredPin } from "../shared/session";
import { registerIpcHandler } from "./ipc-registry";
import { marksOf, type ProgressStore } from "./review/progress";
import type { SessionStore } from "./sessions";

export function registerSessionIpcHandlers(
  sessionStore: SessionStore,
  progressStore: ProgressStore,
  sessionsRepinned: Promise<void>,
): void {
  registerIpcHandler(IpcChannel.sessionsList, async () => {
    await sessionsRepinned;
    return sessionStore.list();
  });

  registerIpcHandler(IpcChannel.sessionsCreate, (request) => sessionStore.create(request.source));

  registerIpcHandler(IpcChannel.sessionsUpdate, (incoming) => {
    const session = withStoredPin(
      incoming,
      sessionStore.list().sessions.find((stored) => stored.id === incoming.id),
    );
    sessionStore.update(session);
    if (session.reviewPath !== null) {
      void progressStore.write(session.reviewPath, marksOf(session));
    }
  });

  registerIpcHandler(IpcChannel.sessionsDelete, (request) => {
    sessionStore.delete(request.id);
  });

  registerIpcHandler(IpcChannel.sessionsSetActive, (request) => {
    sessionStore.setActive(request.id);
  });

  registerIpcHandler(IpcChannel.sessionsReorder, (request) => {
    sessionStore.reorder(request.ids);
  });
}
