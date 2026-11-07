'use client';

import * as React from 'react';
import {
  ArrowRight,
  Check,
  CheckCheck,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  Search,
  Send,
  SmilePlus,
  Users,
  X,
} from 'lucide-react';

import { useAuth } from '@/components/providers/AuthProvider';
import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  fetchDirectory,
  directoryFullName,
  directoryInitials,
  type DirectoryMember,
} from '@/lib/directory-api';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_BODY,
  MESSAGE_PAGE_SIZE,
  conversationTitle,
  createConversation,
  formatMessageTime,
  getPinnedMessages,
  formatUnreadBadge,
  getAttachmentDownload,
  getPresence,
  listConversations,
  listMessages,
  markConversationRead,
  memberDisplayName,
  newClientMessageId,
  pinMessage,
  unpinMessage,
  sendMessage as sendMessageOverHttp,
  uploadMessageAttachment,
  type Conversation,
  type Message,
  type MessageAttachmentRef,
  type PresenceEntry,
} from '@/lib/messaging-api';
import { MessagingSocket, type SocketStatus } from '@/lib/messaging-socket';
import { cn } from '@/lib/utils';
import { CoreEmpty, CoreError, CoreLoading } from './CoreStates';

/**
 * Phase 49F: Internal Messaging page.
 *
 * Reads and writes only conversations the caller belongs to. No request from here
 * carries a user, sender or tenant identifier — scope comes exclusively from the
 * authenticated identity, and membership is re-checked server-side on every call.
 *
 * The WebSocket is an optimisation, never a requirement: the rail, the thread, the
 * composer and read-marking all work over HTTP alone. When a socket is available it
 * removes the need to poll; when it is not, everything still functions and a
 * reconnect recovers the gap via `after`.
 *
 * Message bodies are rendered as text. No `dangerouslySetInnerHTML` anywhere.
 */

/**
 * The composer emoji set — Unicode literals, grouped like a lightweight
 * Telegram picker. No network fetch, no dependency: every glyph is a real
 * character inserted into the draft at the caret.
 */
const EMOJI_GROUPS: Array<{ label: string; items: string[] }> = [
  {
    label: 'چهره‌ها',
    items: [
      '😀',
      '😄',
      '😁',
      '😆',
      '😅',
      '🤣',
      '😂',
      '🙂',
      '😉',
      '😊',
      '😇',
      '🥰',
      '😍',
      '🤩',
      '😘',
      '😗',
      '😚',
      '😋',
      '😛',
      '😜',
      '🤪',
      '😝',
      '🤑',
      '🤗',
      '🤭',
      '🤫',
      '🤔',
      '🫡',
      '🤐',
      '🤨',
      '😐',
      '😑',
      '😶',
      '😏',
      '😒',
      '🙄',
      '😬',
      '🤥',
      '😌',
      '😔',
      '😪',
      '🤤',
      '😴',
      '😷',
      '🤒',
      '🤕',
      '🤢',
      '🤮',
      '🥴',
      '😵',
      '🤯',
      '🤠',
      '🥳',
      '🥸',
      '😎',
      '🤓',
      '🧐',
      '😕',
      '🫤',
      '😟',
      '🙁',
      '☹️',
      '😮',
      '😯',
      '😲',
      '😳',
      '🥺',
      '🥹',
      '😦',
      '😧',
      '😨',
      '😰',
      '😥',
      '😢',
      '😭',
      '😱',
      '😖',
      '😣',
      '😞',
      '😓',
      '😩',
      '😫',
      '🥱',
      '😤',
      '😡',
      '😠',
      '🤬',
      '👍',
      '👎',
      '👌',
      '✌️',
      '🤞',
      '🤟',
      '🤘',
      '🤙',
      '👈',
      '👉',
      '👆',
      '👇',
      '☝️',
      '✋',
      '🤚',
      '🖐️',
      '🖖',
      '👋',
      '🤝',
      '👏',
      '🙌',
      '👐',
      '🤲',
      '🙏',
      '💪',
    ],
  },
  {
    label: 'قلب و حال‌وحس',
    items: [
      '❤️',
      '🧡',
      '💛',
      '💚',
      '💙',
      '💜',
      '🖤',
      '🤍',
      '🤎',
      '💔',
      '❣️',
      '💕',
      '💞',
      '💓',
      '💗',
      '💖',
      '💘',
      '💝',
      '✨',
      '⭐',
      '🌟',
      '💫',
      '🔥',
      '💥',
      '💢',
      '💦',
      '💨',
      '🎉',
      '🎊',
      '🏆',
      '🥇',
      '🥈',
      '🥉',
      '⚡',
      '🌈',
      '☀️',
      '🌙',
      '❄️',
      '🌸',
      '🌺',
      '🌷',
      '🌹',
      '🍀',
      '🌿',
      '🎁',
      '🎈',
      '🪄',
      '💎',
      '🔔',
      '📌',
      '📎',
      '✅',
      '❌',
      '⚠️',
      '❓',
      '❗',
      '💯',
    ],
  },
  {
    label: 'کاری و سازمانی',
    items: [
      '💼',
      '📊',
      '📈',
      '📉',
      '🗂️',
      '📁',
      '📂',
      '🗃️',
      '📝',
      '📄',
      '📃',
      '📋',
      '📑',
      '🖊️',
      '✏️',
      '🖋️',
      '🖌️',
      '🔍',
      '🔎',
      '🔒',
      '🔓',
      '🔑',
      '🛡️',
      '⚙️',
      '🔧',
      '🔨',
      '🖥️',
      '💻',
      '🖨️',
      '📱',
      '☎️',
      '📞',
      '📠',
      '📧',
      '📨',
      '📩',
      '✉️',
      '📤',
      '📥',
      '📦',
      '🗳️',
      '📅',
      '📆',
      '🗓️',
      '⏰',
      '⏱️',
      '⌛',
      '⏳',
      '🚀',
      '✈️',
      '🚗',
      '🏢',
      '🏦',
      '🏥',
      '🏭',
      '🧑‍💼',
      '👔',
      '🧾',
      '💳',
      '💵',
      '💰',
    ],
  },
];
function sortMessagesDescending(messages: Message[]): Message[] {
  return [...messages].sort((a, b) => {
    const delta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    return delta !== 0 ? delta : b.id.localeCompare(a.id);
  });
}

/**
 * Merges arriving messages into the current list.
 *
 * Deduplicates on both `id` and `clientMessageId`, so a message that arrives over
 * the socket AND comes back from the HTTP fallback appears once — that overlap is
 * expected, not exceptional.
 */
function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map(existing.map((message) => [message.id, message]));
  const clientKeys = new Set(
    existing.map((message) => message.clientMessageId).filter(Boolean) as string[]
  );

  for (const message of incoming) {
    if (byId.has(message.id)) continue;
    if (message.clientMessageId && clientKeys.has(message.clientMessageId)) continue;

    byId.set(message.id, message);
    if (message.clientMessageId) clientKeys.add(message.clientMessageId);
  }

  return sortMessagesDescending([...byId.values()]);
}

/**
 * Applies ONE server-authoritative row update (pin/unpin) to the already-loaded window.
 *
 * `mergeMessages` above deliberately only INSERTS rows it has not seen — page loads and
 * reconnect recovery replay older pages that must never overwrite newer state — so folding
 * a pin toggle through it silently dropped the change: the pinned banner moved while the
 * message row kept its old `pinnedAt` (wrong icon, wrong affordance) until a reload.
 * Patching by id is the operation these callbacks actually need, and it is a no-op when the
 * message is outside the loaded window.
 */
function patchLoadedMessage(existing: Message[], patched: Message): Message[] {
  return existing.map((message) => (message.id === patched.id ? patched : message));
}

/**
 * Avatar from the member's REAL `avatarUrl`; initials only as the fallback (missing or broken
 * image — the `onError` swap never leaves a dead icon).
 *
 * MODULE SCOPE, NOT A CLOSURE INSIDE THE VIEW. Declared inside `CoreMessagesView` this was a
 * NEW component TYPE on every render, so any unrelated re-render discarded the `broken` state
 * and re-mounted the image (`react-hooks/static-components`). The only thing it needed from the
 * view — which member's URL to show — is now passed in, the same way `HrEmployeesView`'s
 * module-scope `Avatar` takes its employee.
 */
function Avatar({
  url,
  className,
  fallback,
}: {
  url?: string;
  className?: string;
  fallback: React.ReactNode;
}) {
  const [broken, setBroken] = React.useState(false);
  if (url && !broken) {
    return (
      // An avatar is an arbitrary remote URL chosen by the user, so the Next image optimizer
      // cannot be configured for it — the same documented exception `HrEmployeesView` and
      // `HrDashboardView` already carry.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        aria-hidden="true"
        onError={() => setBroken(true)}
        className={cn('object-cover', className)}
      />
    );
  }
  return <div className={cn('grid place-items-center', className)}>{fallback}</div>;
}

export function CoreMessagesView() {
  const { user } = useAuth();
  const selfId = user?.sub ?? '';

  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = React.useState(false);
  const [typingUsers, setTypingUsers] = React.useState<string[]>([]);
  const [socketStatus, setSocketStatus] = React.useState<SocketStatus>('idle');

  const [isLoadingRail, setIsLoadingRail] = React.useState(true);
  const [isLoadingThread, setIsLoadingThread] = React.useState(false);
  const [isSending, setIsSending] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  // Stitch rail: segmented type filter + member/title filter — both client-side
  // over the rail's own data, so no request is fabricated for filtering.
  const [railTab, setRailTab] = React.useState<'all' | 'direct' | 'group'>('all');
  const [railQuery, setRailQuery] = React.useState('');
  // New-conversation picker over the REAL directory contract.
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [directory, setDirectory] = React.useState<DirectoryMember[]>([]);
  const [isCreating, setIsCreating] = React.useState(false);
  // Authoritative pinned list for the active thread (GET /:id/pinned).
  const [pinned, setPinned] = React.useState<Message[]>([]);
  // Presence is real: `GET /conversations/:id/presence` per loaded rail card,
  // and re-fetched when the thread opens so the header chip never lies.
  const [presenceMap, setPresenceMap] = React.useState<Map<string, PresenceEntry[]>>(new Map());
  // In-thread search — filters the messages already loaded, like the
  // reference's «جستجو در این گفتگو».
  const [chatSearchOpen, setChatSearchOpen] = React.useState(false);
  const [chatQuery, setChatQuery] = React.useState('');
  // Composer attachments: uploaded first (`POST /:id/attachments`), then their
  // ids ride on `sendMessage.attachmentIds` — the reference's paperclip.
  const [staged, setStaged] = React.useState<MessageAttachmentRef[]>([]);
  const [isUploading, setIsUploading] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  // Emoji picker: inserts at the CARET (Telegram behaviour), updates the same
  // draft the send button reads — pure client state, no API.
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const [emojiGroup, setEmojiGroup] = React.useState(0);
  const draftRef = React.useRef<HTMLTextAreaElement | null>(null);
  // Mobile: rail OR thread visible; `lg:` and up always show both (the
  // reference's split view). Selecting a conversation opens the thread.
  const [mobileThread, setMobileThread] = React.useState(false);
  // Re-arms loading/cleared in the retry handler (same commit as the token
  // bump), so the rail effect needs no in-effect setter resets. First mount is
  // covered by the initial `isLoadingRail: true`.
  const { token: reloadToken, reload } = useReloadToken(setIsLoadingRail, setError);
  // Thread-load arming for conversation switches happens here, synchronously
  // during render (guarded by the previous id) — never in the effect body
  // (`react-hooks/set-state-in-effect`): selecting arms the skeleton and
  // clears typing, deselecting empties the thread. Mount (null → null) is a
  // no-op.
  const [prevActiveId, setPrevActiveId] = React.useState(activeId);
  if (prevActiveId !== activeId) {
    setPrevActiveId(activeId);
    if (!activeId) {
      setMessages([]);
      setHasMoreMessages(false);
      setPinned([]);
    } else {
      setIsLoadingThread(true);
      setTypingUsers([]);
    }
  }

  const socketRef = React.useRef<MessagingSocket | null>(null);
  // The active conversation is read inside socket callbacks, which are created once;
  // a ref keeps them looking at the current value instead of a stale closure. The
  // ref is written only in this effect (never during render — `react-hooks/refs`),
  // and because it is a DIRECT useRef the callbacks below do not need it in their
  // dependency arrays. The callbacks run strictly post-effect, so no read observes
  // a stale value on first paint.
  const activeIdRef = React.useRef<string | null>(activeId);
  React.useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);
  // Socket handlers are bound once; a ref keeps presence/read updates pointed
  // at the current conversation list rather than a stale closure.
  const conversationsRef = React.useRef<Conversation[]>(conversations);
  React.useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const describeError = (err: unknown, fallback: string) => ({
    message: err instanceof Error ? err.message : fallback,
    status: err instanceof CoreApiError ? err.status : null,
  });

  /** Replaces one conversation in the rail, keeping newest-activity ordering. */
  const upsertConversation = React.useCallback((conversation: Conversation) => {
    setConversations((prev) => {
      const next = prev.some((item) => item.id === conversation.id)
        ? prev.map((item) => (item.id === conversation.id ? conversation : item))
        : [conversation, ...prev];

      return [...next].sort((a, b) => {
        const aTime = new Date(a.lastMessageAt ?? a.createdAt).getTime();
        const bTime = new Date(b.lastMessageAt ?? b.createdAt).getTime();
        return bTime - aTime;
      });
    });
  }, []);

  // Rail load. Also selects the first conversation, so the page is never an empty
  // frame when the user does have threads.
  React.useEffect(() => {
    let cancelled = false;

    listConversations({ limit: 100 })
      .then((result) => {
        if (cancelled) return;
        const items = result.items ?? [];
        setConversations(items);
        setActiveId((current) => current ?? items[0]?.id ?? null);
        setIsLoadingRail(false);
        // Presence per card — the reference's online dots, but only for the
        // conversations the rail actually lists. Failures leave a card with
        // no dot rather than a fake «online».
        items.forEach((c) => {
          getPresence(c.id)
            .then((entries) => {
              if (cancelled) return;
              setPresenceMap((prev) => new Map(prev).set(c.id, entries));
            })
            .catch(() => {});
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setConversations([]);
        setError(describeError(err, 'دریافت گفت‌وگو‌ها با خطا مواجه شد.'));
        setIsLoadingRail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  // One socket for the lifetime of the page. Handlers are registered once and read
  // mutable state through refs, so the connection is never torn down and rebuilt
  // just because a different conversation was selected.
  React.useEffect(() => {
    const socket = new MessagingSocket({
      onStatusChange: setSocketStatus,
      onMessage: (message) => {
        if (message.conversationId === activeIdRef.current) {
          setMessages((prev) => mergeMessages(prev, [message]));
        }
      },
      onRecovered: (conversationId, recovered) => {
        // Everything that arrived while the socket was down, re-read from Postgres.
        if (conversationId === activeIdRef.current) {
          setMessages((prev) => mergeMessages(prev, recovered));
        }
      },
      onConversationUpdated: upsertConversation,
      // ✓✓ source of truth: the OTHER member's read marker moved forward —
      // fold it into that conversation's member row, no extra request.
      onRead: ({ conversationId, userId, lastReadAt }) => {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  members: c.members.map((m) => (m.id === userId ? { ...m, lastReadAt } : m)),
                }
              : c
          )
        );
      },
      // Presence broadcast carries no conversationId (it is per-USER), so
      // every loaded card containing that user gets the update.
      // Pin state patches in place: the frame carries the full updated row, so
      // both the stream entry and the banner list update without a refetch.
      onPinned: (message) => {
        setMessages((prev) => patchLoadedMessage(prev, message));
        setPinned((prev) => [message, ...prev.filter((m) => m.id !== message.id)]);
      },
      onUnpinned: (message) => {
        setMessages((prev) => patchLoadedMessage(prev, message));
        setPinned((prev) => prev.filter((m) => m.id !== message.id));
      },
      onPresence: ({ userId, status }) => {
        setPresenceMap((prev) => {
          const next = new Map(prev);
          for (const c of conversationsRef.current) {
            if (!c.members.some((m) => m.id === userId)) continue;
            const entries = next.get(c.id) ?? [];
            const idx = entries.findIndex((e) => e.userId === userId);
            const entry = { userId, status };
            next.set(
              c.id,
              idx === -1 ? [...entries, entry] : entries.map((e, i) => (i === idx ? entry : e))
            );
          }
          return next;
        });
      },
      onTyping: ({ conversationId, userId, isTyping }) => {
        if (conversationId !== activeIdRef.current) return;
        setTypingUsers((prev) =>
          isTyping
            ? prev.includes(userId)
              ? prev
              : [...prev, userId]
            : prev.filter((id) => id !== userId)
        );
      },
    });

    socketRef.current = socket;
    void socket.connect();

    return () => {
      socket.dispose();
      socketRef.current = null;
    };
  }, [upsertConversation]);

  // Thread load. Marks the conversation read and subscribes the socket to it, so the
  // first page and the authorization probe are one round trip. The arming/reset
  // for a conversation switch lives in the render-time adjustment above; this
  // effect only settles.
  React.useEffect(() => {
    if (!activeId) return;

    let cancelled = false;

    listMessages(activeId, { limit: MESSAGE_PAGE_SIZE })
      .then(async (result) => {
        if (cancelled) return;
        const items = sortMessagesDescending(result.items ?? []);
        setMessages(items);
        setHasMoreMessages(Boolean(result.hasMore));
        setIsLoadingThread(false);

        // Seed the recovery anchor with the newest message actually rendered.
        socketRef.current?.subscribe(activeId, items[0]?.id ?? null);

        // Re-read presence when the thread opens so the header chip is fresh.
        getPresence(activeId)
          .then((entries) => {
            if (cancelled) return;
            setPresenceMap((prev) => new Map(prev).set(activeId, entries));
          })
          .catch(() => {});

        // Pinned banner — authoritative read alongside the thread.
        getPinnedMessages(activeId)
          .then((items) => {
            if (!cancelled) setPinned(items ?? []);
          })
          .catch(() => {});

        try {
          await markConversationRead(activeId);
          setConversations((prev) =>
            prev.map((item) => (item.id === activeId ? { ...item, unreadCount: 0 } : item))
          );
        } catch {
          // A failed read-mark leaves the badge as it was; it is not worth surfacing
          // an error over, and the next open retries.
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMessages([]);
        setHasMoreMessages(false);
        setError(describeError(err, 'دریافت پیام‌ها با خطا مواجه شد.'));
        setIsLoadingThread(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeId]);

  const activeConversation = conversations.find((item) => item.id === activeId) ?? null;

  /**
   * Sends the draft.
   *
   * ALWAYS goes over HTTP. The socket has no acknowledgement, so a socket-only send
   * cannot tell the difference between delivered and dropped; the HTTP call returns
   * the persisted message, which is what the thread renders. `clientMessageId` makes
   * this safe: the server treats a repeat as the same message rather than a second
   * one, so nothing is duplicated when the socket also delivers it.
   */
  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();

    const body = draft.trim();
    if (!activeId || body.length > MAX_MESSAGE_BODY) return;
    // A send with ONLY attachments is valid — the reference attaches files.
    if (body.length === 0 && staged.length === 0) return;

    setIsSending(true);
    try {
      const created = await sendMessageOverHttp(activeId, {
        body,
        clientMessageId: newClientMessageId(),
        attachmentIds: staged.map((a) => a.id),
      });

      setMessages((prev) => mergeMessages(prev, [created]));
      setDraft('');
      setStaged([]);
      socketRef.current?.setTyping(activeId, false);
    } catch (err: unknown) {
      setError(describeError(err, 'ارسال پیام با خطا مواجه شد.'));
    } finally {
      setIsSending(false);
    }
  };

  /** Picks files → uploads each → stages the returned refs for the next send. */
  const handleAttach = async (files: FileList | null) => {
    if (!files || !activeId) return;
    const room = MAX_ATTACHMENTS_PER_MESSAGE - staged.length;
    const picked = [...files].slice(0, room);
    if (picked.length === 0) return;
    const oversized = picked.find((f) => f.size > MAX_ATTACHMENT_BYTES);
    if (oversized) {
      setError(describeError(null, `«${oversized.name}» از سقف ۱۰ مگابایت بزرگ‌تر است.`));
      return;
    }
    setIsUploading(true);
    try {
      for (const file of picked) {
        const ref = await uploadMessageAttachment(activeId, file);
        setStaged((prev) => [...prev, ref]);
      }
    } catch (err: unknown) {
      setError(describeError(err, 'بار‌گذاری پیوست با خطا مواجه شد.'));
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /** Toggles pin on a message. The server returns the updated row — the
      authoritative response patches state; no optimistic flip to roll back. */
  const togglePin = async (message: Message) => {
    if (!activeId) return;
    try {
      const updated = message.pinnedAt
        ? await unpinMessage(activeId, message.id)
        : await pinMessage(activeId, message.id);
      setMessages((prev) => patchLoadedMessage(prev, updated));
      setPinned((prev) =>
        updated.pinnedAt
          ? [updated, ...prev.filter((m) => m.id !== updated.id)]
          : prev.filter((m) => m.id !== updated.id)
      );
    } catch (err: unknown) {
      setError(describeError(err, 'تغییر وضعیت پین با خطا مواجه شد.'));
    }
  };

  /** Jumps the stream to a pinned message — scrolls if loaded, otherwise
      walks older pages (bounded by hasMore) until it appears. */
  const jumpToMessage = async (messageId: string) => {
    const el = () => document.querySelector(`[data-message-id="${messageId}"]`);
    let guard = 20; // at most 20 extra pages (600 msgs) before giving up.
    while (!el() && hasMoreMessages && guard-- > 0) {
      await loadOlder();
      await new Promise((r) => setTimeout(r, 60));
    }
    el()?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** Downloads via the authorized route — never a fabricated URL. */
  const handleDownload = (attachmentId: string) => {
    getAttachmentDownload(attachmentId)
      .then((d) => window.open(d.url, '_blank', 'noopener'))
      .catch(() => setError(describeError(null, 'دریافت پیوست ناموفق بود.')));
  };

  /** Opens the member picker; the directory read happens only on demand. */
  const openPicker = () => {
    setPickerOpen((v) => !v);
    if (directory.length === 0) {
      fetchDirectory({ limit: 50 })
        .then((r) => setDirectory(r.items ?? []))
        .catch(() => setError(describeError(null, 'دریافت فهرست کاربران ناموفق بود.')));
    }
  };

  /** Starts a DIRECT thread with the picked member — idempotent server-side. */
  const startDirect = async (member: DirectoryMember) => {
    setIsCreating(true);
    try {
      const convo = await createConversation({ type: 'DIRECT', participantIds: [member.id] });
      upsertConversation(convo);
      setActiveId(convo.id);
      setMobileThread(true);
      setPickerOpen(false);
    } catch (err: unknown) {
      setError(describeError(err, 'ایجاد گفت‌وگو با خطا مواجه شد.'));
    } finally {
      setIsCreating(false);
    }
  };

  /** Loads one older page. Cursor is the oldest message currently held.
      Preserves scroll position so prepending history never jumps the view. */
  const streamRef = React.useRef<HTMLDivElement | null>(null);
  const loadOlder = async () => {
    if (!activeId || messages.length === 0) return;

    const oldest = messages[messages.length - 1];
    const el = streamRef.current;
    const before = el ? { height: el.scrollHeight, top: el.scrollTop } : null;
    try {
      const page = await listMessages(activeId, {
        cursor: oldest.id,
        limit: MESSAGE_PAGE_SIZE,
      });
      setMessages((prev) => mergeMessages(prev, page.items ?? []));
      setHasMoreMessages(Boolean(page.hasMore));
      if (el && before) {
        requestAnimationFrame(() => {
          el.scrollTop = el.scrollHeight - before.height + before.top;
        });
      }
    } catch (err: unknown) {
      setError(describeError(err, 'دریافت پیام‌های قبلی با خطا مواجه شد.'));
    }
  };

  const handleDraftChange = (value: string) => {
    setDraft(value);
    // Typing is ephemeral and best-effort: if there is no socket, nothing is sent and
    // nothing breaks.
    if (activeId) socketRef.current?.setTyping(activeId, value.trim().length > 0);
  };

  /** Inserts an emoji at the caret position, keeping the surrounding text. */
  const insertEmoji = (emoji: string) => {
    const el = draftRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = (draft.slice(0, start) + emoji + draft.slice(end)).slice(0, MAX_MESSAGE_BODY);
    setDraft(next);
    if (activeId) socketRef.current?.setTyping(activeId, next.trim().length > 0);
    // Restore focus + caret after React re-renders the textarea.
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const typingLabel = React.useMemo(() => {
    if (!activeConversation || typingUsers.length === 0) return null;

    const names = typingUsers
      .map((id) => activeConversation.members.find((member) => member.id === id))
      .filter(Boolean)
      .map((member) => memberDisplayName(member!));

    if (names.length === 0) return null;
    return `${names.join('، ')} در حال نوشتن...`;
  }, [activeConversation, typingUsers]);

  /* Rail filter — client-side over the loaded list, never a fabricated read. */
  const query = railQuery.trim();
  const filteredConversations = conversations.filter((c) => {
    if (railTab === 'direct' && c.type !== 'DIRECT') return false;
    if (railTab === 'group' && c.type !== 'GROUP') return false;
    if (query && !conversationTitle(c, selfId).includes(query) && !c.id.includes(query))
      return false;
    return true;
  });
  const directCount = conversations.filter((c) => c.type === 'DIRECT').length;
  const groupCount = conversations.length - directCount;

  const isOnline = (conversationId: string): boolean | null => {
    const entries = presenceMap.get(conversationId);
    if (!entries) return null;
    return entries.some((e) => e.userId !== selfId && e.status === 'online');
  };

  /** «آخرین بازدید» for a DIRECT peer — latest lastSeenAt among the offline
      members, from the server-recorded timestamp, never a client guess. */
  const lastSeenLabel = (conversationId: string): string | null => {
    const entries = presenceMap.get(conversationId);
    if (!entries) return null;
    const seen = entries
      .filter((e) => e.userId !== selfId && e.lastSeenAt)
      .map((e) => e.lastSeenAt as string)
      .sort()
      .pop();
    return seen ? `آخرین بازدید: ${formatMessageTime(seen)}` : null;
  };

  const initials = (name: string) =>
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0])
      .join('') || '•';

  /**
   * ✓✓ rule: an own message is READ once any other member's `lastReadAt`
   * passed its createdAt. The member row comes from the live conversation
   * state — the `message.read` socket frame and the REST payload both carry it.
   */
  const isReadByOthers = (message: Message): boolean => {
    if (!activeConversation) return false;
    const created = new Date(message.createdAt).getTime();
    return activeConversation.members.some(
      (m) => m.id !== selfId && m.lastReadAt != null && new Date(m.lastReadAt).getTime() >= created
    );
  };

  const senderName = (message: Message) =>
    message.senderId === selfId
      ? 'شما'
      : memberDisplayName(
          activeConversation?.members.find((m) => m.id === message.senderId) ?? {
            id: '',
            firstName: null,
            lastName: null,
            avatarUrl: null,
            jobTitle: null,
          }
        );

  const visibleMessages = chatQuery.trim()
    ? messages.filter((m) => m.body.includes(chatQuery.trim()))
    : messages;

  /** Date separators like the reference — a pill between day boundaries. */
  const dayLabel = (iso: string) =>
    new Date(iso).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });

  /**
   * The member's own `avatarUrl`, resolved across the loaded conversations — the lookup the
   * inline `Avatar` used to perform for itself before it moved to module scope.
   */
  const avatarUrlFor = (userId: string): string | undefined =>
    (
      activeConversation?.members.find((m) => m.id === userId) ??
      conversations.flatMap((c) => c.members).find((m) => m.id === userId)
    )?.avatarUrl ?? undefined;

  const statusBadge = (c: Conversation) => {
    if (c.type === 'GROUP') {
      return (
        <span className="rounded border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 text-[9px] text-blue-500 dark:text-blue-300">
          گروه • {toPersianDigits(c.members.length)} عضو
        </span>
      );
    }
    const online = isOnline(c.id);
    if (online === null) return null;
    return (
      <span
        className={cn(
          'rounded border px-1.5 py-0.5 text-[9px]',
          online
            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
            : 'border-border bg-muted text-muted-foreground'
        )}
      >
        {online ? 'آنلاین و فعال' : 'آفلاین'}
      </span>
    );
  };

  const presenceDot = (c: Conversation) => {
    const online = isOnline(c.id);
    if (online === null) return null;
    return (
      <span
        aria-hidden="true"
        className={cn(
          'absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-card',
          online ? 'bg-emerald-500' : 'bg-muted-foreground/60'
        )}
      />
    );
  };

  const activeOnline = activeId ? isOnline(activeId) : null;

  if (isLoadingRail) {
    return <CoreLoading label="در حال بار‌گذاری گفت‌وگو‌ها..." lines={4} />;
  }

  return (
    <div className="flex h-[calc(100dvh-9rem)] min-h-[30rem] flex-col gap-3">
      {error && (
        <CoreError message={error.message} onRetry={error.status === 401 ? undefined : reload} />
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-border bg-card/60">
        {/* ============================ RAIL ============================ */}
        <aside
          aria-label="فهرست گفت‌وگو‌ها"
          data-testid="conversation-rail"
          className={cn(
            'w-full shrink-0 flex-col border-e border-border bg-muted/20 md:w-80 lg:w-96 lg:flex',
            mobileThread ? 'hidden' : 'flex'
          )}
        >
          {/* Rail header + new-conversation + tabs + filter */}
          <div className="space-y-3 border-b border-border p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-foreground">کانال‌ها و پیام‌ها</h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  تنها اعضای هر گفت‌وگو به آن دسترسی دارند
                </p>
              </div>
              <div className="relative">
                <button
                  type="button"
                  onClick={openPicker}
                  aria-expanded={pickerOpen}
                  title="گفتگوی جدید"
                  className="grid h-9 w-9 place-items-center rounded-xl bg-primary text-primary-foreground shadow-md transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </button>
                {pickerOpen && (
                  <div
                    className="absolute end-0 top-11 z-30 w-64 overflow-hidden rounded-xl border border-border bg-popover shadow-elevated"
                    data-testid="member-picker"
                  >
                    <p className="border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                      شروع گفت‌وگو با:
                    </p>
                    <ul className="max-h-56 overflow-y-auto p-1.5">
                      {directory
                        .filter((m) => m.id !== selfId)
                        .map((m) => (
                          <li key={m.id}>
                            <button
                              type="button"
                              disabled={isCreating}
                              onClick={() => void startDirect(m)}
                              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-right transition hover:bg-muted disabled:opacity-50"
                            >
                              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/15 text-[10px] font-bold text-primary">
                                {directoryInitials(m)}
                              </span>
                              <span className="min-w-0">
                                <span className="block truncate text-xs font-medium text-foreground">
                                  {directoryFullName(m)}
                                </span>
                                {m.jobTitle && (
                                  <span className="block truncate text-[10px] text-muted-foreground">
                                    {m.jobTitle}
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        ))}
                      {directory.length === 0 && (
                        <li className="px-3 py-4 text-center text-xs text-muted-foreground">
                          در حال دریافت فهرست...
                        </li>
                      )}
                    </ul>
                  </div>
                )}
              </div>
            </div>

            {/* Segmented tabs — counts from the loaded rail, never estimates. */}
            <div className="flex items-center rounded-xl border border-border bg-background p-1 text-xs font-medium">
              {(
                [
                  { id: 'all', label: `همه (${toPersianDigits(conversations.length)})` },
                  { id: 'direct', label: `مستقیم (${toPersianDigits(directCount)})` },
                  { id: 'group', label: `گروه‌ها (${toPersianDigits(groupCount)})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={railTab === t.id}
                  onClick={() => setRailTab(t.id)}
                  className={cn(
                    'flex-1 rounded-lg py-1.5 text-center transition',
                    railTab === t.id
                      ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Filter — client-side over the loaded rail. */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={railQuery}
                onChange={(e) => setRailQuery(e.target.value)}
                placeholder="فیلتر مخاطب یا شناسه..."
                aria-label="فیلتر گفت‌وگو‌ها"
                className="w-full rounded-lg border border-border bg-background py-1.5 ps-8 pe-3 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          {/* Conversation cards */}
          <div className="flex-1 space-y-1.5 overflow-y-auto p-2">
            {conversations.length === 0 && !error && <CoreEmpty message="هنوز گفت‌وگویی ندارید." />}
            {filteredConversations.map((conversation) => {
              const badge = formatUnreadBadge(conversation.unreadCount);
              const title = conversationTitle(conversation, selfId);
              const active = conversation.id === activeId;
              return (
                <button
                  key={conversation.id}
                  type="button"
                  onClick={() => {
                    setActiveId(conversation.id);
                    setMobileThread(true);
                  }}
                  aria-current={active ? 'true' : undefined}
                  data-testid="conversation-row"
                  className={cn(
                    'group relative flex w-full items-start gap-3 rounded-xl p-3 text-right transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'border border-primary/40 bg-primary/15 shadow-sm'
                      : 'border border-transparent hover:border-border hover:bg-muted/40'
                  )}
                >
                  <div className="relative shrink-0">
                    {conversation.type === 'GROUP' ? (
                      <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-tr from-amber-600 to-rose-600 text-xs font-bold text-white shadow">
                        <Users className="h-4 w-4" aria-hidden="true" />
                      </div>
                    ) : (
                      <Avatar
                        url={avatarUrlFor(
                          conversation.members.find((m) => m.id !== selfId)?.id ?? ''
                        )}
                        className={cn(
                          'h-10 w-10 rounded-xl text-xs font-bold shadow',
                          active
                            ? 'bg-gradient-to-tr from-primary to-cyan-500 text-white'
                            : 'border border-border bg-muted text-muted-foreground'
                        )}
                        fallback={initials(title)}
                      />
                    )}
                    {presenceDot(conversation)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <h3
                        className={cn(
                          'truncate text-xs font-bold',
                          active ? 'text-foreground' : 'text-foreground/80'
                        )}
                        title={title}
                      >
                        {title}
                      </h3>
                      <span
                        className={cn(
                          'shrink-0 text-[10px]',
                          active ? 'text-primary' : 'text-muted-foreground'
                        )}
                      >
                        {conversation.lastMessageAt
                          ? formatMessageTime(conversation.lastMessageAt)
                          : ''}
                      </span>
                    </div>
                    {conversation.lastMessage && (
                      <p className="truncate text-[11px] text-muted-foreground">
                        {conversation.lastMessage.body}
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-between">
                      {statusBadge(conversation)}
                      {badge && (
                        <span className="grid h-4 w-4 place-items-center rounded-full bg-primary text-[9px] font-bold text-primary-foreground">
                          {toPersianDigits(badge)}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
            {filteredConversations.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                موردی با این فیلتر یافت نشد.
              </p>
            )}
          </div>

          {/* Connectivity bar — REAL socket status, not decoration. */}
          <div className="flex items-center justify-between border-t border-border bg-muted/30 p-2.5 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5" data-testid="socket-status">
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  socketStatus === 'open' ? 'bg-emerald-400' : 'bg-amber-400'
                )}
                aria-hidden="true"
              />
              {socketStatus === 'open' ? 'متصل و همگام' : 'حالت باز‌خوانی'}
            </span>
          </div>
        </aside>

        {/* ========================== CHAT WINDOW ========================== */}
        <main
          className={cn(
            'relative min-w-0 flex-1 flex-col bg-background',
            mobileThread ? 'flex' : 'hidden lg:flex'
          )}
          aria-label="گفت‌وگو"
        >
          {activeConversation ? (
            <>
              {/* Thread header */}
              <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/20 px-4 backdrop-blur-md sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setMobileThread(false)}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
                    title="بازگشت به فهرست"
                  >
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div className="relative shrink-0">
                    {activeConversation.type === 'GROUP' ? (
                      <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-tr from-primary via-blue-600 to-cyan-500 text-sm font-bold text-white shadow-md">
                        <Users className="h-4 w-4" aria-hidden="true" />
                      </div>
                    ) : (
                      <Avatar
                        url={avatarUrlFor(
                          activeConversation.members.find((m) => m.id !== selfId)?.id ?? ''
                        )}
                        className="h-10 w-10 rounded-xl bg-gradient-to-tr from-primary via-blue-600 to-cyan-500 text-sm font-bold text-white shadow-md"
                        fallback={initials(conversationTitle(activeConversation, selfId))}
                      />
                    )}
                    {activeOnline === true && (
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-background bg-emerald-500"
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-bold text-foreground">
                        {conversationTitle(activeConversation, selfId)}
                      </h2>
                      {activeOnline === true && (
                        <span className="hidden items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 sm:flex">
                          <span
                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"
                            aria-hidden="true"
                          />
                          برخط و دردسترس
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {activeConversation.type === 'GROUP'
                        ? `گفت‌وگوی گروهی • ${toPersianDigits(activeConversation.members.length)} عضو`
                        : activeOnline === false
                          ? ((activeId ? lastSeenLabel(activeId) : null) ??
                            activeConversation.members.find((m) => m.id !== selfId)?.jobTitle ??
                            'گفت‌وگوی مستقیم')
                          : (activeConversation.members.find((m) => m.id !== selfId)?.jobTitle ??
                            'گفت‌وگوی مستقیم')}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setChatSearchOpen((v) => !v);
                      setChatQuery('');
                    }}
                    aria-expanded={chatSearchOpen}
                    title="جستجو در این گفتگو"
                    className={cn(
                      'rounded-xl p-2 transition-colors',
                      chatSearchOpen
                        ? 'bg-primary/15 text-primary'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    <Search className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </header>

              {/* In-thread search bar — filters the loaded stream, no fake read. */}
              {chatSearchOpen && (
                <div className="flex items-center gap-2 border-b border-border bg-primary/5 px-4 py-2 sm:px-6">
                  <Search className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <input
                    type="search"
                    value={chatQuery}
                    onChange={(e) => setChatQuery(e.target.value)}
                    placeholder="جستجو در پیام‌های این گفت‌وگو..."
                    aria-label="جستجو در گفت‌وگو"
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  {chatQuery && (
                    <button
                      type="button"
                      onClick={() => setChatQuery('')}
                      className="text-muted-foreground hover:text-foreground"
                      title="پاک کردن"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

              {/* Pinned banner — latest pin first, click jumps to the message. */}
              {pinned.length > 0 && (
                <button
                  type="button"
                  onClick={() => void jumpToMessage(pinned[0].id)}
                  data-testid="pinned-banner"
                  className="flex w-full items-center gap-2.5 border-b border-border bg-amber-500/10 px-4 py-2 text-right transition hover:bg-amber-500/15 sm:px-6"
                >
                  <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                      پیام پین‌شده{pinned.length > 1 && ` • ${toPersianDigits(pinned.length)} پیام`}
                    </span>
                    <span className="block truncate text-xs text-foreground">{pinned[0].body}</span>
                  </span>
                </button>
              )}

              {/* Message stream */}
              <div
                ref={streamRef}
                className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6"
                data-testid="message-list"
              >
                {isLoadingThread && <CoreLoading label="در حال بار‌گذاری پیام‌ها..." lines={3} />}
                {!isLoadingThread && visibleMessages.length === 0 && (
                  <CoreEmpty
                    message={
                      chatQuery ? 'پیامی مطابق جستجو یافت نشد.' : 'در این گفت‌وگو پیامی وجود ندارد.'
                    }
                  />
                )}
                {!isLoadingThread && visibleMessages.length > 0 && (
                  <>
                    {hasMoreMessages && !chatQuery && (
                      <button
                        type="button"
                        onClick={() => void loadOlder()}
                        className="mx-auto block rounded-xl border border-border px-3 py-1.5 text-xs text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        پیام‌های قبلی
                      </button>
                    )}
                    {[...visibleMessages].reverse().map((message, i, arr) => {
                      const own = message.senderId === selfId;
                      const showSeparator =
                        i === 0 || dayLabel(arr[i - 1].createdAt) !== dayLabel(message.createdAt);
                      return (
                        <React.Fragment key={message.id}>
                          {showSeparator && (
                            <div className="my-2 flex items-center justify-center">
                              <span className="rounded-full border border-border bg-muted px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-sm">
                                {dayLabel(message.createdAt)}
                              </span>
                            </div>
                          )}
                          <div
                            data-testid="message-row"
                            data-message-id={message.id}
                            data-own={own ? 'true' : 'false'}
                            className={cn(
                              'flex items-start gap-3 max-w-2xl',
                              own ? 'me-auto flex-row-reverse text-left' : 'max-w-2xl'
                            )}
                          >
                            <Avatar
                              url={avatarUrlFor(message.senderId)}
                              className={cn(
                                'mt-1 h-8 w-8 shrink-0 rounded-lg text-xs font-bold text-white shadow',
                                own ? 'bg-primary' : 'bg-gradient-to-tr from-primary to-cyan-500'
                              )}
                              fallback={initials(senderName(message))}
                            />
                            <div className={cn('min-w-0 space-y-1', own && 'items-end')}>
                              <div className={cn('flex items-center gap-2', own && 'justify-end')}>
                                <span
                                  className={cn(
                                    'text-xs font-bold',
                                    own ? 'text-primary' : 'text-foreground'
                                  )}
                                >
                                  {senderName(message)}
                                </span>
                                <span className="text-[10px] text-muted-foreground">
                                  {formatMessageTime(message.createdAt)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void togglePin(message)}
                                  title={message.pinnedAt ? 'لغو پین' : 'پین کردن پیام'}
                                  data-testid="pin-toggle"
                                  className={cn(
                                    'rounded p-0.5 transition hover:bg-muted',
                                    message.pinnedAt
                                      ? 'text-amber-500'
                                      : 'text-muted-foreground/50 hover:text-foreground'
                                  )}
                                >
                                  {message.pinnedAt ? (
                                    <PinOff className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <Pin className="h-3 w-3" aria-hidden="true" />
                                  )}
                                </button>
                                {own && (
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-0.5 text-[9px]',
                                      isReadByOthers(message)
                                        ? 'text-primary'
                                        : 'text-muted-foreground'
                                    )}
                                    title={isReadByOthers(message) ? 'خوانده شده' : 'ارسال شده'}
                                    data-testid="read-receipt"
                                    data-read={isReadByOthers(message) ? 'true' : 'false'}
                                  >
                                    {isReadByOthers(message) ? (
                                      <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                    ) : (
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    {isReadByOthers(message) ? 'خوانده شده' : 'ارسال شده'}
                                  </span>
                                )}
                              </div>
                              <div
                                className={cn(
                                  'rounded-2xl p-3.5 text-xs leading-relaxed shadow-sm sm:text-sm',
                                  own
                                    ? 'rounded-tl-sm bg-gradient-to-r from-primary to-blue-600 text-primary-foreground'
                                    : 'rounded-tr-sm border border-border bg-muted/50 text-foreground'
                                )}
                              >
                                {message.body && (
                                  <p className="whitespace-pre-line break-words">{message.body}</p>
                                )}
                                {message.attachments.length > 0 && (
                                  <ul
                                    className={cn(
                                      'space-y-2',
                                      message.body && 'mt-2.5 border-t pt-2.5',
                                      own ? 'border-white/20' : 'border-border'
                                    )}
                                  >
                                    {message.attachments.map((attachment) => (
                                      <li
                                        key={attachment.id}
                                        className={cn(
                                          'flex items-center justify-between gap-2.5 rounded-lg p-2',
                                          own ? 'bg-white/10' : 'bg-background/60'
                                        )}
                                      >
                                        <span className="flex min-w-0 items-center gap-2">
                                          <Paperclip
                                            className="h-3.5 w-3.5 shrink-0"
                                            aria-hidden="true"
                                          />
                                          <span className="min-w-0">
                                            <span className="block truncate text-[11px] font-semibold">
                                              {attachment.fileName}
                                            </span>
                                            <span
                                              className={cn(
                                                'text-[9px]',
                                                own ? 'text-white/70' : 'text-muted-foreground'
                                              )}
                                            >
                                              {toPersianDigits(Math.ceil(attachment.size / 1024))}{' '}
                                              کیلوبایت
                                            </span>
                                          </span>
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => handleDownload(attachment.id)}
                                          className={cn(
                                            'shrink-0 rounded-md px-2 py-1 text-[10px] font-medium transition',
                                            own
                                              ? 'bg-white/20 hover:bg-white/30'
                                              : 'bg-muted hover:bg-muted/70 text-foreground'
                                          )}
                                        >
                                          دریافت
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    })}
                  </>
                )}
              </div>

              {/* Typing indicator — real socket event, not decoration. */}
              {typingLabel && (
                <p
                  aria-live="polite"
                  className="shrink-0 px-4 pb-1 text-xs text-muted-foreground sm:px-6"
                >
                  {typingLabel}
                </p>
              )}

              {/* Composer — glass box, attach + send over the SAME contracts. */}
              <footer className="shrink-0 border-t border-border bg-muted/20 p-3 backdrop-blur-md sm:p-4">
                <form onSubmit={handleSend} className="mx-auto max-w-4xl space-y-2">
                  {staged.length > 0 && (
                    <ul className="flex flex-wrap gap-1.5" data-testid="staged-attachments">
                      {staged.map((a) => (
                        <li
                          key={a.id}
                          className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-2 py-1 text-[11px] text-foreground"
                        >
                          <Paperclip className="h-3 w-3" aria-hidden="true" />
                          <span className="max-w-36 truncate">{a.fileName}</span>
                          <button
                            type="button"
                            onClick={() => setStaged((prev) => prev.filter((x) => x.id !== a.id))}
                            aria-label={`حذف ${a.fileName}`}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="rounded-2xl border border-border bg-background/80 p-2.5 transition-all focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/30">
                    <label htmlFor="message-draft" className="sr-only">
                      متن پیام
                    </label>
                    <textarea
                      id="message-draft"
                      ref={draftRef}
                      value={draft}
                      onChange={(event) => handleDraftChange(event.target.value)}
                      maxLength={MAX_MESSAGE_BODY}
                      rows={2}
                      className="w-full resize-none border-0 bg-transparent p-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none sm:text-sm"
                      placeholder="پیام خود را بنویسید..."
                    />
                    <div className="flex items-center justify-between border-t border-border/50 pt-2">
                      <div className="flex items-center gap-1 text-muted-foreground">
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setEmojiOpen((v) => !v)}
                            aria-expanded={emojiOpen}
                            title="ایموجی"
                            className={cn(
                              'rounded-lg p-2 transition hover:bg-muted hover:text-foreground',
                              emojiOpen && 'bg-muted text-foreground'
                            )}
                          >
                            <SmilePlus className="h-4 w-4" aria-hidden="true" />
                          </button>
                          {emojiOpen && (
                            <div
                              className="absolute bottom-full mb-2 start-0 z-30 w-72 overflow-hidden rounded-xl border border-border bg-popover shadow-elevated"
                              data-testid="emoji-picker"
                            >
                              <div className="flex border-b border-border">
                                {EMOJI_GROUPS.map((g, i) => (
                                  <button
                                    key={g.label}
                                    type="button"
                                    onClick={() => setEmojiGroup(i)}
                                    aria-pressed={emojiGroup === i}
                                    className={cn(
                                      'flex-1 px-2 py-1.5 text-[11px] font-medium transition',
                                      emojiGroup === i
                                        ? 'bg-primary/15 text-primary'
                                        : 'text-muted-foreground hover:text-foreground'
                                    )}
                                  >
                                    {g.label}
                                  </button>
                                ))}
                              </div>
                              <div
                                className="grid max-h-48 grid-cols-8 gap-0.5 overflow-y-auto p-2"
                                dir="ltr"
                              >
                                {EMOJI_GROUPS[emojiGroup].items.map((e) => (
                                  <button
                                    key={e}
                                    type="button"
                                    onClick={() => {
                                      insertEmoji(e);
                                      setEmojiOpen(false);
                                    }}
                                    className="grid h-8 w-8 place-items-center rounded-md text-lg transition hover:bg-muted"
                                    aria-label={e}
                                  >
                                    {e}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={isUploading || staged.length >= MAX_ATTACHMENTS_PER_MESSAGE}
                          title="پیوست فایل"
                          className="rounded-lg p-2 transition hover:bg-muted hover:text-foreground disabled:opacity-40"
                        >
                          <Paperclip className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(e) => void handleAttach(e.target.files)}
                          data-testid="attachment-input"
                        />
                        {isUploading && <span className="text-[10px]">در حال بار‌گذاری...</span>}
                      </div>
                      <button
                        type="submit"
                        disabled={
                          isSending ||
                          isUploading ||
                          (draft.trim().length === 0 && staged.length === 0)
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-md transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        ارسال پیام
                      </button>
                    </div>
                  </div>
                </form>
              </footer>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center p-8">
              <CoreEmpty message="یک گفت‌وگو را از فهرست انتخاب کنید." />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
