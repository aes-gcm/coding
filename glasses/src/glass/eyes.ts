// Brings the glasses to the page that is wanted. Bluetooth is slow (about 80 ms for a text, 100 to 190 for a picture, 165 for a
// page), so nothing is queued: whenever the last sending is through, what is wanted now is compared with what is there, and the
// most important difference goes next. However fast an answer flows or a voice moves, the glasses are never behind by more than one.
import { CreateStartUpPageContainer, type EvenAppBridge, ImageContainerProperty, ImageRawDataUpdate, ListContainerProperty, ListItemContainerProperty, MenuContainerProperty, MenuItemProperty, RebuildPageContainer, TextContainerProperty, TextContainerUpgrade } from '@evenrealities/even_hub_sdk';
import { type Gray, gray, same } from './gray.ts';
import type { ImageBox, Page, TextBox } from './page.ts';
import { base64, png } from './png.ts';

type Bridge = Pick<EvenAppBridge, 'createStartUpPageContainer' | 'rebuildPageContainer' | 'textContainerUpgrade' | 'updateImageRawData'>;
const menuKey = (p: Page): string => JSON.stringify(p.menu ?? []);

export class Eyes {
  #bridge: Bridge;
  #want: Page | null = null;
  /** What the glasses have: the page, its texts, and its pictures as far as they were sent. */
  #there: { page: Page; texts: Map<number, string>; images: Map<number, Gray> } | null = null;
  #created = false; #busy = false; #failed = 0;
  /** The page has been asked for again, though it looks the same: the focus of a list is to begin at the top. */
  #again = false;
  onChange: () => void = () => {};
  constructor(bridge: Bridge) { this.#bridge = bridge; }

  get page(): Page | null { return this.#want; }
  /** Is this row on the glasses the one that is meant? A tap can still belong to the list before. */
  isRow(index: number, name?: string): boolean {
    const want = this.#want, l = want?.boxes.find((b) => b.kind === 'list');
    return !!l && !this.#again && this.#there?.page.layout === want!.layout && (name === undefined || l.items[index] === name);
  }
  show(p: Page, again = false): void { this.#want = p; if (again) this.#again = true; this.onChange(); void this.#pump(); }
  /** After the glasses were away nothing is certain. */
  forget(): void { this.#there = null; void this.#pump(); }

  async #pump(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      while (this.#want) {
        const p = this.#want;
        let ok: boolean | null;
        // A phone that never answers must not hold everything up for ever.
        try { ok = await Promise.race([this.#step(p), new Promise<boolean>((r) => setTimeout(() => r(false), 6000))]); } catch { ok = false; }
        if (ok === null) { if (p === this.#want) break; continue; }
        if (ok) { this.#failed = 0; continue; }
        if (++this.#failed > 4) { this.#failed = 0; break; }
        await new Promise((r) => setTimeout(r, 200 * this.#failed));
      }
    } finally { this.#busy = false; }
  }

  /** One sending. Null: there is nothing to do. */
  async #step(p: Page): Promise<boolean | null> {
    const t = this.#there;
    if (!t || t.page.layout !== p.layout || menuKey(t.page) !== menuKey(p) || this.#again) return this.#lay(p);
    const text = p.boxes.find((b): b is TextBox => b.kind === 'text' && t.texts.get(b.id) !== key(b) && b.capture === true) ?? p.boxes.find((b): b is TextBox => b.kind === 'text' && t.texts.get(b.id) !== key(b));
    const image = p.boxes.find((b): b is ImageBox => b.kind === 'image' && !same(b.image ?? gray(b.w, b.h), t.images.get(b.id) ?? gray(b.w, b.h)));
    // Texts first; but a picture is not left waiting while an answer flows.
    if (text && !(image && this.#texts > 2)) {
      this.#texts++;
      const ok = await this.#bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: text.id, containerName: text.name, content: text.text, textColor: text.bright ?? 4 }));
      if (ok) t.texts.set(text.id, key(text));
      return ok;
    }
    this.#texts = 0;
    if (!image) return null;
    const g = image.image ?? gray(image.w, image.h);
    const ok = (await this.#bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: image.id, containerName: image.name, imageData: base64(await png(g)) }))) === 'success';
    if (ok) t.images.set(image.id, g);
    return ok;
  }
  #texts = 0;

  async #lay(p: Page): Promise<boolean> {
    this.#again = false;
    const at = (b: Page['boxes'][number]) => ({ xPosition: b.x, yPosition: b.y, width: b.w, height: b.h, containerID: b.id, containerName: b.name, ...(b.z === undefined ? {} : { zOrderIndex: b.z }) });
    const page = {
      containerTotalNum: p.boxes.length,
      textObject: p.boxes.flatMap((b) => (b.kind === 'text' ? [new TextContainerProperty({ ...at(b), content: b.text, textColor: b.bright ?? 4, isEventCapture: b.capture ? 1 : 0, borderWidth: b.border ?? 0, borderColor: b.borderColor ?? 0, borderRadius: b.radius ?? 0, paddingLength: b.pad ?? 0 })] : [])),
      listObject: p.boxes.flatMap((b) => (b.kind === 'list' ? [new ListContainerProperty({ ...at(b), isEventCapture: 1, borderWidth: 0, paddingLength: 0, itemContainer: new ListItemContainerProperty({ itemCount: b.items.length, itemWidth: b.itemWidth, isItemSelectBorderEn: 1, itemName: b.items }) })] : [])),
      imageObject: p.boxes.flatMap((b) => (b.kind === 'image' ? [new ImageContainerProperty(at(b))] : [])),
      ...(p.menu?.length ? { menuObject: new MenuContainerProperty({ menuItems: p.menu.map((m) => new MenuItemProperty({ itemName: m.name, itemID: m.id })) }) } : {}),
    };
    let ok = false;
    if (!this.#created) {
      ok = (await this.#bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))) === 0;
      this.#created = ok;
      // The page of the phone was loaded again while the glasses still had ours: then only a rebuild is taken.
      if (!ok && this.#failed > 0) { ok = await this.#bridge.rebuildPageContainer(new RebuildPageContainer(page)); this.#created = ok; }
    } else {
      ok = await this.#bridge.rebuildPageContainer(new RebuildPageContainer(page));
      // The glasses may have lost the page altogether: then only a first one is taken.
      if (!ok && this.#failed > 1) ok = (await this.#bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))) === 0;
    }
    if (ok) this.#there = { page: p, texts: new Map(p.boxes.flatMap((b) => (b.kind === 'text' ? [[b.id, key(b)] as const] : []))), images: new Map() };
    return ok;
  }
}
const key = (b: TextBox): string => `${b.bright ?? 4} ${b.text}`;
