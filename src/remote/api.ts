// Messages between a linked device and this computer, inside the encrypted connection. Types only: the page and the
// computer share them.
//
//   computer {t:'locked'}            after the handshake, and again when the device was idle for too long
//   device   {t:'unlock'} | {t:'resume'}   a passkey signature, or the ticket of an unlock not long ago
//   device   {t:'link'}              instead of these, on a connection made with a link
//   computer {t:'ready'}             from here on requests are answered; before it, nothing is
import type { ClientMessage } from '../control/client.js';
import type { Detail, ViewItem } from '../control/view.js';
import type { SessionState, WireImage } from '../control/protocol.js';
import type { Assertion } from './passkey.js';

export interface HostInfo {
  name: string;
  platform: string;
  version: string;
}

export interface SessionSummary {
  sid: string;
  name: string;
  title: string;
  cwd: string;
  model?: string;
  busy: boolean;
  since?: number;
  phase?: SessionState['phase'];
  /** What the agent waits on the user for. */
  asks: Array<'permission' | 'question' | 'plan'>;
  started: number;
  chatId?: string;
  /** "app": in a window of the macOS app; otherwise in a terminal. */
  place?: 'app';
  /** false: it runs an older coding and can only be restarted. */
  control: boolean;
}

export interface ChatSummary {
  id: string;
  title: string;
  cwd: string;
  updated: number;
  model?: string;
  prompts: number;
  last?: string;
  /** The open session that has it. */
  sid?: string;
}

export interface DeviceInfo {
  id: string;
  name: string;
  added: number;
  seen: number;
  notify: boolean;
  me: boolean;
}

export type HostMessage =
  | { t: 'locked'; host: HostInfo; why?: string }
  | { t: 'ready'; ticket: string; host: HostInfo; device: { id: string; name: string; notify: boolean }; push: string; sessions: SessionSummary[] }
  | { t: 'sessions'; sessions: SessionSummary[] }
  /** A message of a watched session's control channel. */
  | { t: 's'; sid: string; m: ClientMessage }
  | { t: 'gone'; sid: string }
  /** Everything said so far in a dictation; `done`: it has ended by itself. */
  | { t: 'voice'; id: number; text: string; done?: true }
  | { t: 'res'; id: number; ok: true; r: unknown }
  | { t: 'res'; id: number; ok: false; error: string };

export interface LinkRequest {
  t: 'link';
  name: string;
  credentialId: string;
  /** SPKI, base64url. */
  passkey: string;
  /** Proof that the passkey was made, or used, for this connection. */
  created?: { clientDataJSON: string; authenticatorData: string };
  assertion?: Assertion;
}

export type DeviceMessage =
  | LinkRequest
  | { t: 'unlock'; assertion: Assertion }
  | { t: 'resume'; ticket: string }
  /** The page is on the screen, showing this session; sent when that changes and every minute. */
  | { t: 'active'; visible: boolean; sid?: string }
  | { t: 'req'; id: number; m: string; p: unknown };

/** Requests to the computer. Those to one session go through `session`. */
export interface HostRequests {
  session: { p: { sid: string; m: string; p: unknown }; r: unknown };
  watch: { p: { sid: string }; r: null };
  unwatch: { p: { sid: string }; r: null };
  chats: { p: { q?: string; offset?: number; limit?: number }; r: { chats: ChatSummary[]; total: number } };
  /** A saved chat, read without opening it. */
  chat: { p: { id: string; before?: number; limit?: number }; r: { title: string; cwd: string; start: number; items: ViewItem[]; sid?: string } };
  chatDetail: { p: { id: string; item: string }; r: Detail };
  /** Open a session in a terminal window on the computer: a new chat, or a saved one. */
  open: { p: { cwd?: string; chat?: string; model?: string; name?: string; text?: string; images?: WireImage[] }; r: { sid: string } };
  close: { p: { sid: string }; r: null };
  /** Delete a saved chat for good. Not one that is open. */
  delete: { p: { chat: string }; r: null };
  restart: { p: { sid: string }; r: { sid: string } };
  folders: { p: Record<string, never>; r: { home: string; recent: string[] } };
  browse: { p: { path: string }; r: { path: string; parent?: string; folders: string[]; /** Windows, at the root of a drive: the other ones. */ drives?: string[] } };
  /** Dictation, one at a time: the device sends mono 16 kHz s16le in base64, the computer writes it down. */
  voiceStart: { p: { live: boolean }; r: { id: number } };
  voiceAudio: { p: { id: number; pcm: string }; r: null };
  voiceStop: { p: { id: number }; r: { text: string } };
  voiceCancel: { p: { id: number }; r: null };
  models: { p: Record<string, never>; r: { models: Array<{ ref: string; group: string; name: string }>; current?: string; /** What a new session starts with, as `current`. */ effort?: string } };
  devices: { p: Record<string, never>; r: DeviceInfo[] };
  revoke: { p: { id: string }; r: null };
  /** A link for one more device. */
  link: { p: Record<string, never>; r: { url: string; expires: number } };
  push: { p: { subscription: { endpoint: string; p256dh: string; auth: string } | null }; r: null };
  testPush: { p: Record<string, never>; r: null };
}

export type HostMethod = keyof HostRequests;
