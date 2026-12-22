// What can be done with a saved chat besides reading it.
import { app } from './app.js';
import type { Host } from './host.js';
import { nicePath } from './logic.js';
import { Sheet } from './sheet.js';
import { Confirm } from './ui.js';

export function ChatSheet({ h, id, title, cwd, onClose, onGone }: { h: Host; id: string; title: string; cwd: string; onClose: () => void; onGone?: () => void }) {
  return (
    <Sheet title="Chat" onClose={onClose}>{(close) => <>
      <div class="about"><b>{title}</b><span>{nicePath(cwd, h.folders?.home)}</span></div>
      <div class="card">
        <Confirm class="line danger" label="Delete chat" sure="Delete it for good? Tap again" onYes={() => close(async () => { if (await app.try(h.deleteChat(id))) onGone?.(); })} />
      </div>
    </>}</Sheet>
  );
}
