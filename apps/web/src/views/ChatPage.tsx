import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Attachment, type ChannelBookmark, type ChannelNotify, type ChatChannel, type ChatMember, type ChatMessage, type ChatMessageDeleted, type ReactionGroup } from "../lib/api.js";
import { useStillOn } from "../lib/useStillOn.js";
import { useAuth } from "../lib/auth.js";
import { getSocket } from "../lib/socket.js";
import { ChatActions, PeoplePicker } from "../components/ChatActions.js";
import { QuickAdd } from "../components/QuickAdd.js";
import { LinkPreviews, parseAppLink } from "../components/LinkPreview.js";
import { cn } from "../lib/utils.js";
import { initialsOf } from "../lib/initials.js";

/**
 * DMs have no name of their own — they're labelled with the *other* members:
 * one person's full name, or first names for a group (row 39).
 */
function channelLabel(c: ChatChannel, meId: string) {
  if (c.type === "dm") {
    const others = c.members.filter((m) => m.id !== meId);
    if (!others.length) return c.members[0]?.name ?? "Direct message";
    if (others.length === 1) return others[0]!.name;
    return others.map((m) => m.name.split(" ")[0]).join(", ");
  }
  return c.name ?? "channel";
}

export function ChatPage() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  const navigate = useNavigate();
  const meId = useAuth().user!.id;
  const { data: channels = [] } = useQuery({ queryKey: ["channels"], queryFn: api.getChannels });
  const qc = useQueryClient();

  // Row 42: badges follow new messages and read marks from any device.
  useEffect(() => {
    const socket = getSocket();
    const changed = () => qc.invalidateQueries({ queryKey: ["channels"] });
    socket.on("chat:unread", changed);
    socket.on("chat:read", changed);
    return () => {
      socket.off("chat:unread", changed);
      socket.off("chat:read", changed);
    };
  }, [qc]);

  const stillOn = useStillOn("/chat");
  // Auto-select the first channel when none is chosen.
  useEffect(() => {
    // Row 128: on a phone the channel list is its own screen, so don't jump into a channel uninvited.
    const desktop = typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches;
    if (!channelId && channels[0] && desktop && stillOn()) {
      navigate({ to: "/chat/$channelId", params: { channelId: channels[0].id } });
    }
  }, [channelId, channels, navigate, stillOn]);

  const [searchOpen, setSearchOpen] = useState(false);
  // Ctrl/Cmd+K opens search from anywhere on the chat page. It stops here (the
  // document listener runs before window), so the app-wide palette does not
  // also open and take the focus from the chat panel's input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const projectChannels = channels.filter((c) => c.type === "channel" && c.projectId && !c.project?.archived);
  const namedChannels = channels.filter((c) => c.type === "channel" && !c.projectId);
  const dmChannels = channels.filter((c) => c.type === "dm");

  return (
    <div className="flex h-dvh flex-1 overflow-hidden">
      {/* Channel list */}
      <div className={`${channelId ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-r border-border bg-[#fbfbfa] md:w-60`} data-testid="chat-channel-list">
        <div className="flex items-center border-b border-border px-4 py-3 text-sm font-semibold">
          Chat
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className={cn("ml-auto rounded-md border border-border px-2 py-0.5 text-[11px] font-normal text-slate-500 hover:bg-muted", searchOpen && "bg-indigo-50 text-indigo-700")}
            title="Search messages (Ctrl+K)"
          >
            🔍 Search <kbd className="ml-1 rounded border border-border px-1 text-[9px]">⌘K</kbd>
          </button>
        </div>
        <ChatActions onOpen={(id) => navigate({ to: "/chat/$channelId", params: { channelId: id } })} />
        <div className="flex-1 overflow-y-auto px-2 py-2">
          {projectChannels.length > 0 && (
            <>
              <Section title="Projects" />
              {projectChannels.map((c) => (
                <ChannelRow key={c.id} c={c} active={c.id === channelId} label={c.name ?? "project"} dot={c.project?.color} />
              ))}
            </>
          )}
          <Section title="Channels" />
          {namedChannels.map((c) => (
            <ChannelRow key={c.id} c={c} active={c.id === channelId} label={`${c.isPrivate ? "🔒" : "#"} ${channelLabel(c, meId)}`} />
          ))}
          {namedChannels.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No channels yet — create or browse one above.</p>}
          <Section title="Direct Messages" />
          {dmChannels.map((c) => (
            <ChannelRow key={c.id} c={c} active={c.id === channelId} label={channelLabel(c, meId)} dm group={c.members.length > 2} />
          ))}
        </div>
      </div>

      {/* Messages */}
      {channelId ? (
        <MessagePane
          channelId={channelId}
          channel={channels.find((c) => c.id === channelId)}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          Select a channel
        </div>
      )}

      {searchOpen && <SearchPanel channels={channels} meId={meId} onClose={() => setSearchOpen(false)} />}
    </div>
  );
}

function Section({ title }: { title: string }) {
  return (
    <div className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {title}
    </div>
  );
}

function ChannelRow({
  c,
  active,
  label,
  dm,
  group,
  dot,
}: {
  c: ChatChannel;
  active: boolean;
  label: string;
  dm?: boolean;
  group?: boolean;
  dot?: string;
}) {
  return (
    <Link
      to="/chat/$channelId"
      params={{ channelId: c.id }}
      className={cn(
        "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition",
        active ? "bg-indigo-50 font-medium text-indigo-700" : "text-slate-600 hover:bg-muted",
      )}
    >
      {dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: dot }} />}
      {dm && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-medium text-indigo-700">
          {group ? c.members.length - 1 : label[0]}
        </span>
      )}
      <span className={cn("truncate", !active && c.unreadCount > 0 && c.notify !== "muted" && "font-semibold text-slate-900", c.notify === "muted" && "text-slate-400")}>{label}</span>
      {c.notify === "muted" && <span className="ml-auto text-[10px] text-slate-400" title="Muted">🔕</span>}
      {!active && c.unreadCount > 0 && c.notify !== "muted" && (
        <span className="ml-auto min-w-[18px] rounded-full bg-indigo-600 px-1.5 py-0.5 text-center text-[10px] font-semibold leading-none text-white" title={`${c.unreadCount} unread`}>
          {c.unreadCount > 99 ? "99+" : c.unreadCount}
        </span>
      )}
    </Link>
  );
}

function MessagePane({ channelId, channel }: { channelId: string; channel?: ChatChannel }) {
  const qc = useQueryClient();
  const meId = useAuth().user!.id;
  const [threadId, setThreadId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"files" | "pins" | null>(null);
  const [taskFrom, setTaskFrom] = useState<ChatMessage | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);

  const { data: messages = [] } = useQuery({
    queryKey: ["messages", channelId],
    queryFn: () => api.getMessages(channelId),
  });

  useEffect(() => setThreadId(null), [channelId]);

  // Row 42: remember where I'd read up to when I opened this channel, so the
  // "New messages" line stays put while I read, then mark everything read.
  const [marker, setMarker] = useState<{ channelId: string; at: string | null } | null>(null);
  useEffect(() => {
    if (channel && marker?.channelId !== channelId) setMarker({ channelId, at: channel.lastReadAt });
  }, [channel, channelId, marker]);

  const markRead = useMutation({
    mutationFn: () => api.markChannelRead(channelId),
    onSuccess: ({ lastReadAt }) =>
      qc.setQueryData<ChatChannel[]>(["channels"], (old = []) => old.map((c) => (c.id === channelId ? { ...c, unreadCount: 0, lastReadAt } : c))),
  });
  const lastAt = messages.at(-1)?.createdAt;
  useEffect(() => {
    if (!channel) return;
    const behind = channel.unreadCount > 0 || (lastAt && (!channel.lastReadAt || new Date(lastAt) > new Date(channel.lastReadAt)));
    if (behind && !markRead.isPending) markRead.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, lastAt, channel?.unreadCount]);

  const firstUnreadIdx =
    marker && marker.channelId === channelId
      ? messages.findIndex((m) => m.kind !== "system" && m.author.id !== meId && (!marker.at || new Date(m.createdAt) > new Date(marker.at)))
      : -1;

  // Join the channel room and listen for live messages. Replies (row 40) go
  // into their thread and bump the parent's count instead of the channel.
  useEffect(() => {
    const socket = getSocket();
    socket.emit("join", channelId);
    const onNew = (msg: ChatMessage) => {
      if (msg.channelId !== channelId) return;
      if (msg.attachments?.length) qc.invalidateQueries({ queryKey: ["channel-files", channelId] });
      if (msg.parentMessageId) {
        const parentId = msg.parentMessageId;
        qc.setQueryData<ThreadData>(["thread", channelId, parentId], (old) =>
          old && !old.replies.some((r) => r.id === msg.id) ? { ...old, replies: [...old.replies, msg] } : old,
        );
        qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) =>
          old.map((m) => (m.id === parentId ? { ...m, replyCount: (m.replyCount ?? 0) + 1, lastReplyAt: msg.createdAt } : m)),
        );
        return;
      }
      qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) =>
        old.some((m) => m.id === msg.id) ? old : [...old, msg],
      );
    };
    socket.on("message:new", onNew);
    // Row 44: a reaction toggled by anyone in the channel. `reacted` is
    // recomputed for *this* viewer from the user list.
    const onReaction = (p: { messageId: string; parentMessageId: string | null; reactions: ReactionGroup[] }) =>
      applyReactions(qc, channelId, meId, p);
    socket.on("message:reaction", onReaction);
    // Row 46: pins and bookmarks changed by anyone.
    const onPin = (p: { messageId: string; pinnedAt: string | null }) => applyPin(qc, channelId, p);
    const onBookmarks = () => qc.invalidateQueries({ queryKey: ["channels"] });
    socket.on("message:pin", onPin);
    socket.on("channel:bookmarks", onBookmarks);
    const onDeleted = (p: ChatMessageDeleted) => applyDeleted(qc, channelId, p);
    socket.on("message:deleted", onDeleted);
    // After a reconnect (API restart, flaky network) the server has forgotten
    // our room, so join again or live messages silently stop.
    const rejoin = () => socket.emit("join", channelId);
    socket.on("connect", rejoin);
    return () => {
      socket.emit("leave", channelId);
      socket.off("message:new", onNew);
      socket.off("message:reaction", onReaction);
      socket.off("message:pin", onPin);
      socket.off("channel:bookmarks", onBookmarks);
      socket.off("message:deleted", onDeleted);
      socket.off("connect", rejoin);
    };
  }, [channelId, qc, meId]);

  const react = useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) => api.reactToMessage(channelId, messageId, emoji),
    onSuccess: (p) => applyReactions(qc, channelId, meId, p),
  });
  const pin = useMutation({
    mutationFn: (messageId: string) => api.togglePin(channelId, messageId),
    onSuccess: (p) => applyPin(qc, channelId, p),
  });
  const del = useMutation({
    mutationFn: (messageId: string) => api.deleteChatMessage(channelId, messageId),
    onSuccess: (p) => applyDeleted(qc, channelId, p),
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const send = useMutation({
    mutationFn: ({ body, ids, files }: { body: string; ids: string[]; files: string[] }) => api.sendMessage(channelId, body, undefined, ids, files),
    // The socket echoes it too; this just makes sure it shows even if the socket is down.
    onSuccess: (msg) => {
      qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) => (old.some((m) => m.id === msg.id) ? old : [...old, msg]));
      if (msg.attachments?.length) qc.invalidateQueries({ queryKey: ["channel-files", channelId] });
    },
  });
  const members = channel?.members ?? [];

  const title =
    channel?.type === "dm"
      ? channelLabel(channel, meId)
      : `${channel?.isPrivate && !channel.projectId ? "🔒" : "#"} ${channel?.name ?? ""}`;

  return (
    <div className="flex flex-1 overflow-hidden bg-white">
      <div ref={paneRef} className="relative flex min-w-0 flex-1 flex-col">
        {/* Row 128: phones get a way back to the channel list */}
        <Link to="/chat" className="border-b border-border px-4 py-1.5 text-xs font-medium text-indigo-700 md:hidden" data-testid="chat-back">‹ Channels</Link>
        <ChannelHeader channel={channel} title={title} panel={panel} onTogglePanel={(p) => setPanel((cur) => (cur === p ? null : p))} />

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {messages.length === 0 && (
            <p className="pt-6 text-center text-sm text-muted-foreground">
              {channel?.projectId ? "This is the project's channel. Everyone on the project team is here automatically." : "No messages yet. Say hello!"}
            </p>
          )}
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const isFirstUnread = i === firstUnreadIdx;
            if (m.kind === "system") {
              return (
                <div key={m.id}>
                  {isFirstUnread && <div className="mb-3 h-px bg-red-300" />}
                  <SystemLine m={m} />
                </div>
              );
            }
            return (
              <div key={m.id}>
                {isFirstUnread && (
                  <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-red-500">
                    <span className="h-px flex-1 bg-red-300" />
                    New messages
                    <span className="h-px flex-1 bg-red-300" />
                  </div>
                )}
                <MessageRow
                  m={m}
                  meId={meId}
                  members={members}
                  grouped={Boolean(prev && prev.kind !== "system" && prev.author.id === m.author.id && !prev.replyCount && !isFirstUnread)}
                  onReply={() => setThreadId(m.id)}
                  onReact={(emoji) => react.mutate({ messageId: m.id, emoji })}
                  onPin={() => pin.mutate(m.id)}
                  onMakeTask={() => setTaskFrom(m)}
                  onDelete={canDelete(m, meId, channel) ? () => del.mutate(m.id) : undefined}
                  threadOpen={threadId === m.id}
                />
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        <MentionComposer
          members={members}
          channelId={channelId}
          dropZoneRef={paneRef}
          placeholder={`Message ${title}`}
          pending={send.isPending}
          onSend={(body, ids, files) => send.mutate({ body, ids, files })}
        />
      </div>

      {threadId && <ThreadPane channelId={channelId} channel={channel} messageId={threadId} meId={meId} members={members} onClose={() => setThreadId(null)} />}
      {panel === "files" && !threadId && <FilesPanel channelId={channelId} onClose={() => setPanel(null)} />}
      {taskFrom && (
        <QuickAdd
          open
          onClose={() => setTaskFrom(null)}
          initialText={taskFrom.body.split("\n")[0]!.slice(0, 140)}
          source={{
            messageId: taskFrom.id,
            channelId,
            channelName: channel?.type === "dm" ? "a direct message" : `#${channel?.name ?? ""}`,
            authorName: taskFrom.author.name,
            body: taskFrom.body,
          }}
          onCreated={(t) => {
            const task = { ...t, status: null };
            const patch = (m: ChatMessage) => (m.id === taskFrom.id ? { ...m, task } : m);
            qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) => old.map(patch));
            setTaskFrom(null);
          }}
        />
      )}
      {panel === "pins" && !threadId && <PinsPanel channelId={channelId} meId={meId} members={members} onUnpin={(id) => pin.mutate(id)} onClose={() => setPanel(null)} />}
    </div>
  );
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * One message. Hovering shows "Reply" (row 40); a message that already has
 * replies shows the count as a link into its thread.
 */
function MessageRow({
  m,
  meId,
  members,
  grouped,
  onReply,
  onReact,
  onPin,
  onMakeTask,
  onDelete,
  threadOpen,
  compact,
}: {
  m: ChatMessage;
  meId: string;
  members: ChatMember[];
  grouped?: boolean;
  onReply?: () => void;
  onReact?: (emoji: string) => void;
  onPin?: () => void;
  onMakeTask?: () => void;
  onDelete?: () => void;
  threadOpen?: boolean;
  compact?: boolean;
}) {
  const mine = m.author.id === meId;
  const [picker, setPicker] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (m.deleted) {
    return (
      <div className={cn("-mx-2 flex gap-3 px-2 py-0.5", threadOpen && "bg-indigo-50/60")}>
        <div className={cn("shrink-0", compact ? "w-7" : "w-9")} />
        <div className="min-w-0 flex-1">
          <p className="text-sm italic text-muted-foreground">This message was deleted.</p>
          {onReply && (m.replyCount ?? 0) > 0 && (
            <button type="button" onClick={onReply} className="mt-1 flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline">
              💬 {m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}
            </button>
          )}
        </div>
      </div>
    );
  }
  const initials = initialsOf(m.author.name);
  return (
    <div className={cn("group relative -mx-2 flex gap-3 rounded-md px-2 py-0.5 hover:bg-muted/40", grouped && "-mt-2", threadOpen && "bg-indigo-50/60")}>
      <div className={cn("shrink-0", compact ? "w-7" : "w-9")}>
        {!grouped && (
          <span
            className={cn(
              "flex items-center justify-center rounded-full font-semibold text-white",
              compact ? "h-7 w-7 text-[10px]" : "h-9 w-9 text-xs",
              mine ? "bg-indigo-500" : "bg-slate-400",
            )}
          >
            {initials}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {m.pinnedAt && (
          <div className="mb-0.5 flex items-center gap-1 text-[10px] font-medium text-amber-700">
            📌 Pinned
          </div>
        )}
        {(!grouped || m.pinnedAt) && (
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-slate-800">{m.author.name}</span>
            <span className="text-[11px] text-muted-foreground">{fmtTime(m.createdAt)}</span>
          </div>
        )}
        {m.body && <MessageBody body={m.body} members={members} meId={meId} />}
        {m.body && <LinkPreviews text={m.body} compact={compact} />}
        {m.attachments && m.attachments.length > 0 && <AttachmentList files={m.attachments} compact={compact} />}
        {m.task && (
          <Link
            to="/t/$taskId"
            params={{ taskId: m.task.id }}
            className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800 hover:bg-emerald-100"
            title="Task created from this message"
          >
            ✓ {m.task.reference && <span className="font-medium">{m.task.reference}</span>}
            <span className={cn("truncate", m.task.status?.category === "done" && "line-through opacity-70")}>{m.task.title}</span>
            {m.task.status && (
              <span className="shrink-0 rounded-full px-1.5 text-[10px]" style={{ background: `${m.task.status.color}22`, color: m.task.status.color }}>
                {m.task.status.name}
              </span>
            )}
          </Link>
        )}
        {m.reactions && m.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {m.reactions.map((g) => (
              <button
                key={g.emoji}
                type="button"
                onClick={() => onReact?.(g.emoji)}
                title={g.users.map((u) => u.name).join(", ")}
                className={cn(
                  "flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition",
                  g.reacted ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-border bg-white text-slate-600 hover:border-slate-300",
                )}
              >
                <span>{g.emoji}</span>
                <span className="tabular-nums">{g.count}</span>
              </button>
            ))}
            {onReact && (
              <button type="button" onClick={() => setPicker((v) => !v)} className="rounded-full border border-dashed border-border px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-muted" title="Add reaction">
                ☺+
              </button>
            )}
          </div>
        )}
        {picker && onReact && (
          <div className="mt-1 flex w-fit gap-0.5 rounded-md border border-border bg-white p-1 shadow-lg">
            {QUICK_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => {
                  onReact(e);
                  setPicker(false);
                }}
                className="rounded px-1.5 py-0.5 text-base hover:bg-muted"
              >
                {e}
              </button>
            ))}
          </div>
        )}
        {onReply && (m.replyCount ?? 0) > 0 && (
          <button type="button" onClick={onReply} className="mt-1 flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline">
            💬 {m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}
            {m.lastReplyAt && <span className="font-normal text-muted-foreground">· last {fmtTime(m.lastReplyAt)}</span>}
          </button>
        )}
      </div>
      {(onReply || onReact || onPin || onMakeTask || onDelete) && (
        <div className="absolute right-2 top-0 hidden items-center gap-0.5 rounded-md border border-border bg-white p-0.5 text-[11px] text-slate-600 shadow-sm group-hover:flex">
          {onReact &&
            QUICK_EMOJI.slice(0, 3).map((e) => (
              <button key={e} type="button" onClick={() => onReact(e)} className="rounded px-1 text-sm hover:bg-muted" title={`React ${e}`}>
                {e}
              </button>
            ))}
          {onReact && (
            <button type="button" onClick={() => setPicker((v) => !v)} className="rounded px-1 hover:bg-muted" title="More reactions">
              ☺+
            </button>
          )}
          {onReply && (
            <button type="button" onClick={onReply} className="rounded px-1.5 hover:bg-muted hover:text-indigo-700" title="Reply in thread">
              💬 Reply
            </button>
          )}
          {onPin && (
            <button type="button" onClick={onPin} className={cn("rounded px-1 hover:bg-muted", m.pinnedAt && "text-amber-700")} title={m.pinnedAt ? "Unpin" : "Pin to channel"}>
              📌
            </button>
          )}
          {onMakeTask && !m.task && (
            <button type="button" onClick={onMakeTask} className="rounded px-1.5 hover:bg-muted hover:text-emerald-700" title="Create a task from this message">
              ✓ Task
            </button>
          )}
          {onDelete &&
            (confirmDelete ? (
              <>
                <button type="button" onClick={onDelete} className="rounded bg-red-50 px-1.5 font-medium text-red-700 hover:bg-red-100" title="Delete this message for everyone">
                  Delete?
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="rounded px-1 hover:bg-muted" title="Keep it">
                  ✕
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="rounded px-1 hover:bg-muted hover:text-red-700" title="Delete message">
                🗑
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

type ThreadData = { root: ChatMessage; replies: ChatMessage[] };

/** Row 40: side panel with the original message and its replies. */
function ThreadPane({ channelId, channel, messageId, meId, members, onClose }: { channelId: string; channel?: ChatChannel; messageId: string; meId: string; members: ChatMember[]; onClose: () => void }) {
  const qc = useQueryClient();
  const endRef = useRef<HTMLDivElement>(null);
  const { data } = useQuery({ queryKey: ["thread", channelId, messageId], queryFn: () => api.getThread(channelId, messageId) });

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [data?.replies.length]);

  const react = useMutation({
    mutationFn: ({ id, emoji }: { id: string; emoji: string }) => api.reactToMessage(channelId, id, emoji),
    onSuccess: (p) => applyReactions(qc, channelId, meId, p),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteChatMessage(channelId, id),
    onSuccess: (p) => applyDeleted(qc, channelId, p),
  });
  const reply = useMutation({
    mutationFn: ({ body, ids, files }: { body: string; ids: string[]; files: string[] }) => api.sendMessage(channelId, body, messageId, ids, files),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["thread", channelId, messageId] });
      qc.invalidateQueries({ queryKey: ["messages", channelId] });
    },
  });

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-[#fbfbfa]">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-sm font-semibold">Thread</span>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-muted" aria-label="Close thread">
          ✕
        </button>
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {data ? (
          <>
            <MessageRow m={data.root} meId={meId} members={members} compact onReact={(emoji) => react.mutate({ id: data.root.id, emoji })} onDelete={canDelete(data.root, meId, channel) ? () => del.mutate(data.root.id) : undefined} />
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              {data.replies.length} {data.replies.length === 1 ? "reply" : "replies"}
              <span className="h-px flex-1 bg-border" />
            </div>
            {data.replies.map((r, i) => {
              const prev = data.replies[i - 1];
              return <MessageRow key={r.id} m={r} meId={meId} members={members} compact grouped={Boolean(prev && prev.author.id === r.author.id)} onReact={(emoji) => react.mutate({ id: r.id, emoji })} onDelete={canDelete(r, meId, channel) ? () => del.mutate(r.id) : undefined} />;
            })}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}
        <div ref={endRef} />
      </div>
      <MentionComposer members={members} channelId={channelId} placeholder="Reply in thread…" buttonLabel="Reply" autoFocus pending={reply.isPending} onSend={(body, ids, files) => reply.mutate({ body, ids, files })} />
    </aside>
  );
}

/** The text after a trailing "@", lower-cased — or null when not mentioning. */
function mentionToken(text: string): string | null {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

type Suggestion = { id: string; name: string; hint: string; special: boolean };
const SPECIAL_MENTIONS: Suggestion[] = [
  { id: "channel", name: "channel", hint: "everyone here", special: true },
  { id: "here", name: "here", special: true, hint: "members online now" },
];

/**
 * Row 41 + 43: a one-line composer with an @mention picker and file uploads.
 * The picker lists only people who can see this channel, plus @channel and
 * @here. Files arrive by drag-drop anywhere on the pane, paste, or the 📎
 * button; they upload immediately and go out with the next message.
 */
type PendingFile = { key: string; name: string; size: number; mimeType: string; uploading: boolean; error?: string; attachment?: Attachment; preview?: string };

function MentionComposer({
  members,
  channelId,
  dropZoneRef,
  placeholder,
  onSend,
  pending,
  autoFocus,
  buttonLabel = "Send",
}: {
  members: ChatMember[];
  channelId: string;
  dropZoneRef?: React.RefObject<HTMLDivElement>;
  placeholder: string;
  onSend: (body: string, mentionedUserIds: string[], attachmentIds: string[]) => void;
  pending?: boolean;
  autoFocus?: boolean;
  buttonLabel?: string;
}) {
  const meId = useAuth().user!.id;
  const [draft, setDraft] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const token = mentionToken(draft);
  const suggestions: Suggestion[] =
    token === null || dismissed === token
      ? []
      : [
          ...members
            .filter((m) => m.id !== meId && m.name.toLowerCase().startsWith(token))
            .slice(0, 6)
            .map((m) => ({ id: m.id, name: m.name, hint: "", special: false })),
          ...SPECIAL_MENTIONS.filter((s) => s.name.startsWith(token)),
        ];
  useEffect(() => setCursor(0), [token]);
  useEffect(() => {
    setFiles([]);
    setDraft("");
    setIds([]);
  }, [channelId]);

  function addFiles(list: FileList | File[]) {
    const picked = Array.from(list).filter((f) => f.size > 0);
    if (!picked.length) return;
    const entries: PendingFile[] = picked.map((f) => ({
      key: `${f.name}-${f.size}-${Date.now()}-${Math.random()}`,
      name: f.name,
      size: f.size,
      mimeType: f.type,
      uploading: true,
      preview: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined,
    }));
    setFiles((cur) => [...cur, ...entries]);
    entries.forEach((entry, i) => {
      api
        .uploadFile(picked[i]!, { channelId })
        .then((attachment) => setFiles((cur) => cur.map((f) => (f.key === entry.key ? { ...f, uploading: false, attachment } : f))))
        .catch((err: Error) => setFiles((cur) => cur.map((f) => (f.key === entry.key ? { ...f, uploading: false, error: err.message.includes("413") ? "Too large (25 MB max)" : "Upload failed" } : f))));
    });
  }
  function removeFile(key: string) {
    const f = files.find((x) => x.key === key);
    if (f?.attachment) void api.deleteFile(f.attachment.id).catch(() => undefined);
    if (f?.preview) URL.revokeObjectURL(f.preview);
    setFiles((cur) => cur.filter((x) => x.key !== key));
  }

  // Drag-drop anywhere on the message pane (row 43).
  useEffect(() => {
    const zone = dropZoneRef?.current;
    if (!zone) return;
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      depth += 1;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(e.dataTransfer.files);
    };
    zone.addEventListener("dragenter", enter);
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      zone.removeEventListener("dragenter", enter);
      zone.removeEventListener("dragover", over);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropZoneRef, channelId]);

  function pick(s: Suggestion) {
    setDraft((d) => d.replace(/@[^\s@]*$/, `@${s.name} `));
    if (!s.special) setIds((v) => (v.includes(s.id) ? v : [...v, s.id]));
  }
  const uploading = files.some((f) => f.uploading);
  const ready = files.filter((f) => f.attachment).map((f) => f.attachment!.id);
  const canSend = (draft.trim().length > 0 || ready.length > 0) && !uploading && !pending;
  function submit() {
    if (!canSend) return;
    onSend(draft.trim(), ids, ready);
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setDraft("");
    setIds([]);
    setFiles([]);
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="border-t border-border p-3"
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-indigo-50/80">
          <div className="rounded-xl border-2 border-dashed border-indigo-400 bg-white px-6 py-4 text-sm font-medium text-indigo-700">📎 Drop files to share them here</div>
        </div>
      )}
      <div className="relative">
        {suggestions.length > 0 && (
          <div className="absolute bottom-full left-0 z-20 mb-1 w-64 rounded-md border border-border bg-white py-1 shadow-lg">
            {suggestions.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault(); // keep the input focused
                  pick(s);
                }}
                className={cn("flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm text-slate-700 hover:bg-muted", i === cursor && "bg-muted")}
              >
                <span className={cn("flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold", s.special ? "bg-amber-100 text-amber-800" : "bg-indigo-100 text-indigo-700")}>
                  {s.special ? "@" : initialsOf(s.name)}
                </span>
                <span>@{s.name}</span>
                {s.hint && <span className="ml-auto text-[10px] text-muted-foreground">{s.hint}</span>}
              </button>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {files.map((f) => (
              <div key={f.key} className={cn("relative flex items-center gap-2 rounded-md border px-2 py-1 text-xs", f.error ? "border-red-300 bg-red-50 text-red-700" : "border-border bg-[#fbfbfa] text-slate-700")}>
                {f.preview ? <img src={f.preview} alt="" className="h-10 w-10 rounded object-cover" /> : <span className="text-base">📄</span>}
                <span className="max-w-[160px] truncate">{f.name}</span>
                <span className="text-[10px] text-muted-foreground">{f.uploading ? "uploading…" : f.error ? f.error : fmtSize(f.size)}</span>
                <button type="button" onClick={() => removeFile(f.key)} className="ml-1 text-slate-400 hover:text-red-600" aria-label="Remove file">
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 focus-within:ring-2 focus-within:ring-indigo-500/30">
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && addFiles(e.target.files)} />
          <button type="button" onClick={() => fileInput.current?.click()} title="Attach files" className="text-slate-400 hover:text-indigo-600">
            📎
          </button>
          <input
            autoFocus={autoFocus}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setDismissed(null);
            }}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                addFiles(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (!suggestions.length) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => (c + 1) % suggestions.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => (c - 1 + suggestions.length) % suggestions.length);
              } else if (e.key === "Tab" || e.key === "Enter") {
                e.preventDefault();
                pick(suggestions[cursor] ?? suggestions[0]!);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(token);
              }
            }}
            placeholder={`${placeholder} · @ to mention · drop files`}
            className="min-w-0 flex-1 text-sm outline-none"
          />
          <button type="submit" disabled={!canSend} className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-40">
            {uploading ? "Uploading…" : buttonLabel}
          </button>
        </div>
      </div>
    </form>
  );
}

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Row 43: files on a message — images inline, everything else as a card. */
function AttachmentList({ files, compact }: { files: Attachment[]; compact?: boolean }) {
  const images = files.filter((f) => f.mimeType.startsWith("image/"));
  const others = files.filter((f) => !f.mimeType.startsWith("image/"));
  return (
    <div className="mt-1.5 space-y-1.5">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((f) => (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={`${f.filename} · ${fmtSize(f.sizeBytes)}`}>
              <img src={f.url} alt={f.filename} className={cn("rounded-md border border-border object-cover", compact ? "max-h-32" : "max-h-64 max-w-sm")} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {others.map((f) => (
        <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="flex w-fit max-w-full items-center gap-2 rounded-md border border-border bg-[#fbfbfa] px-2.5 py-1.5 text-xs text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/40">
          <span className="text-base">{fileIcon(f.mimeType, f.filename)}</span>
          <span className="truncate font-medium">{f.filename}</span>
          <span className="shrink-0 text-muted-foreground">{fmtSize(f.sizeBytes)}</span>
        </a>
      ))}
    </div>
  );
}

function fileIcon(mime: string, name: string) {
  if (mime.includes("pdf")) return "📕";
  if (mime.includes("zip") || mime.includes("compressed")) return "🗜️";
  if (mime.includes("sheet") || /\.(xlsx?|csv)$/i.test(name)) return "📊";
  if (mime.includes("presentation") || /\.pptx?$/i.test(name)) return "📽️";
  if (mime.includes("word") || /\.docx?$/i.test(name)) return "📝";
  if (mime.startsWith("video/")) return "🎬";
  if (mime.startsWith("audio/")) return "🎵";
  return "📄";
}

/** Row 43: everything shared in this channel, newest first — images as a grid, files as a list. */
function FilesPanel({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const { data: files = [], isLoading } = useQuery({ queryKey: ["channel-files", channelId], queryFn: () => api.getChannelFiles(channelId) });
  const images = files.filter((f) => f.mimeType.startsWith("image/"));
  const others = files.filter((f) => !f.mimeType.startsWith("image/"));
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-[#fbfbfa]">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-sm font-semibold">
          Files <span className="text-xs font-normal text-muted-foreground">{files.length}</span>
        </span>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-muted" aria-label="Close files">
          ✕
        </button>
      </header>
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : files.length === 0 ? (
          <p className="pt-6 text-center text-sm text-muted-foreground">Nothing shared here yet. Drop a file into the conversation.</p>
        ) : (
          <>
            {images.length > 0 && (
              <section>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Images</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {images.map((f) => (
                    <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={`${f.filename} · ${f.uploadedBy?.name ?? ""}`}>
                      <img src={f.url} alt={f.filename} className="aspect-square w-full rounded-md border border-border object-cover" loading="lazy" />
                    </a>
                  ))}
                </div>
              </section>
            )}
            {others.length > 0 && (
              <section>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Files</p>
                <ul className="space-y-1">
                  {others.map((f) => (
                    <li key={f.id}>
                      <a href={f.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-md border border-border bg-white px-2 py-1.5 text-xs hover:border-indigo-300">
                        <span className="text-base">{fileIcon(f.mimeType, f.filename)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-slate-800">{f.filename}</span>
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {fmtSize(f.sizeBytes)} · {f.uploadedBy?.name ?? "—"} · {new Date(f.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Row 41: a message body with @Name / @channel / @here highlighted; mentions of *you* are amber. */
function MessageBody({ body, members, meId }: { body: string; members: ChatMember[]; meId: string }) {
  const names = members
    .flatMap((m) => [
      { text: m.name, id: m.id },
      { text: m.name.split(" ")[0]!, id: m.id },
    ])
    .sort((a, b) => b.text.length - a.text.length);
  const alts = ["channel", "here", ...names.map((n) => n.text)].map(escapeRe);
  // Mentions (row 41) and URLs (row 48) in one pass so they never overlap.
  const re = new RegExp(`@(${alts.join("|")})(?![\\w])|(https?://[^\\s<>"'\\])]+)`, "gi");
  const parts: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const match of body.matchAll(re)) {
    const start = match.index ?? 0;
    if (start > last) parts.push(body.slice(last, start));
    if (match[2]) {
      const url = match[2];
      const app = parseAppLink(url);
      const label = app ? url.replace(/^https?:\/\/[^/]+/, "") : url;
      parts.push(
        <a key={i++} href={url} target={app ? undefined : "_blank"} rel="noreferrer" className="break-all text-indigo-600 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-800">
          {label}
        </a>,
      );
    } else {
      const token = match[1]!.toLowerCase();
      const special = token === "channel" || token === "here";
      const isMe = names.some((n) => n.text.toLowerCase() === token && n.id === meId);
      parts.push(
        <span key={i++} className={cn("rounded px-1 font-medium", isMe || special ? "bg-amber-100 text-amber-900" : "bg-indigo-50 text-indigo-700")}>
          {match[0]}
        </span>,
      );
    }
    last = start + match[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{parts}</p>;
}

/**
 * Row 39: title, topic, who's here, and the membership controls that make
 * sense for this kind of channel — invite/leave for named channels, a link to
 * the project team for project channels, nothing for DMs.
 */
function ChannelHeader({ channel, title, panel, onTogglePanel }: { channel?: ChatChannel; title: string; panel?: "files" | "pins" | null; onTogglePanel?: (p: "files" | "pins") => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [showMembers, setShowMembers] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [people, setPeople] = useState<Set<string>>(new Set());

  useEffect(() => {
    setShowMembers(false);
    setInviting(false);
    setPeople(new Set());
  }, [channel?.id]);

  const invite = useMutation({
    mutationFn: () => api.addChannelMembers(channel!.id, [...people]),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["channels"] });
      setInviting(false);
      setPeople(new Set());
    },
  });
  const leave = useMutation({
    mutationFn: () => api.leaveChannel(channel!.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["channels"] });
      navigate({ to: "/chat" });
    },
  });

  if (!channel) return <div className="border-b border-border px-5 py-3 text-sm font-semibold">{title}</div>;
  const isProject = Boolean(channel.projectId);
  const isDm = channel.type === "dm";

  return (
    <div className="border-b border-border">
      <div className="flex flex-wrap items-center gap-2 px-5 py-3">
        {channel.project && <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: channel.project.color }} />}
        <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{title}</span>
        {channel.topic && <span className="text-xs text-muted-foreground">— {channel.topic}</span>}
        {isProject && channel.project && (
          <Link to="/projects/$projectId" params={{ projectId: channel.project.id }} title={channel.project.name} className="max-w-[16rem] truncate rounded-full bg-muted px-2 py-0.5 text-[11px] text-slate-600 hover:text-indigo-700">
            Project · {channel.project.name}
          </Link>
        )}
        {channel.isPrivate && !isProject && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-slate-600">Private</span>}
        <div className="ml-auto flex items-center gap-2">
          <NotifyControl channel={channel} />
          {onTogglePanel && (
            <button type="button" onClick={() => onTogglePanel("pins")} className={cn("rounded-md px-2 py-1 text-xs hover:bg-muted", panel === "pins" ? "bg-indigo-50 text-indigo-700" : "text-slate-600")} title="Pinned messages">
              📌 Pins
            </button>
          )}
          {onTogglePanel && (
            <button type="button" onClick={() => onTogglePanel("files")} className={cn("rounded-md px-2 py-1 text-xs hover:bg-muted", panel === "files" ? "bg-indigo-50 text-indigo-700" : "text-slate-600")} title="Files shared in this channel">
              📎 Files
            </button>
          )}
          <button type="button" onClick={() => setShowMembers((v) => !v)} className="rounded-md px-2 py-1 text-xs text-slate-600 hover:bg-muted">
            👥 {channel.members.length}
          </button>
          {!isDm && !isProject && (
            <button type="button" onClick={() => { setInviting((v) => !v); setShowMembers(true); }} className="rounded-md px-2 py-1 text-xs text-indigo-600 hover:bg-indigo-50">
              + Add people
            </button>
          )}
          {!isDm && !isProject && (
            <button type="button" onClick={() => leave.mutate()} className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-muted hover:text-red-600">
              Leave
            </button>
          )}
        </div>
      </div>
      <BookmarksBar channel={channel} />
      {showMembers && (
        <div className="border-t border-border bg-[#fbfbfa] px-5 py-2 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {channel.members.map((m) => (
              <span key={m.id} className="rounded-full border border-border bg-white px-2 py-0.5 text-slate-700">
                {m.name}
              </span>
            ))}
          </div>
          {isProject && (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Members are managed from the project team — assigning someone a task in this project adds them here automatically.
            </p>
          )}
          {isProject && <ActivityFeedToggle channel={channel} />}
          {inviting && (
            <div className="mt-2 w-64 rounded-md border border-border bg-white py-1">
              <PeoplePicker selected={people} onChange={setPeople} exclude={channel.members.map((m) => m.id)} />
              <div className="flex justify-end border-t border-border px-2 pt-1.5">
                <button type="button" disabled={!people.size || invite.isPending} onClick={() => invite.mutate()} className="rounded-md bg-indigo-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-50">
                  Add {people.size || ""}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const QUICK_EMOJI = ["👍", "✅", "🎉", "❤️", "😂", "👀", "🔥", "🙏"];

/** Row 44: write a message's reactions into the channel and thread caches, with `reacted` for this viewer. */
function applyReactions(qc: ReturnType<typeof useQueryClient>, channelId: string, meId: string, p: { messageId: string; reactions: ReactionGroup[] }) {
  const reactions = p.reactions.map((g) => ({ ...g, reacted: g.users.some((u) => u.id === meId) }));
  const patch = (m: ChatMessage) => (m.id === p.messageId ? { ...m, reactions } : m);
  qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) => old.map(patch));
  qc.setQueriesData<ThreadData>({ queryKey: ["thread", channelId] }, (old) => (old ? { root: patch(old.root), replies: old.replies.map(patch) } : old));
}

const NOTIFY_LABEL: Record<ChannelNotify, { icon: string; label: string; hint: string }> = {
  all: { icon: "🔔", label: "All messages", hint: "Every message here lands in your inbox" },
  mentions: { icon: "@", label: "Mentions only", hint: "Only @you, @channel and @here" },
  muted: { icon: "🔕", label: "Muted", hint: "No notifications, no unread badge" },
};

/** Row 45: the bell in the channel header — all / mentions / muted for this channel, just for me. */
function NotifyControl({ channel }: { channel: ChatChannel }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const set = useMutation({
    mutationFn: (notify: ChannelNotify) => api.setChannelNotify(channel.id, notify),
    onSuccess: ({ notify }) => {
      qc.setQueryData<ChatChannel[]>(["channels"], (old = []) => old.map((c) => (c.id === channel.id ? { ...c, notify } : c)));
      setOpen(false);
    },
  });
  const current = NOTIFY_LABEL[channel.notify ?? "mentions"];
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn("rounded-md px-2 py-1 text-xs hover:bg-muted", channel.notify === "muted" ? "text-slate-400" : "text-slate-600")}
        title={`Notifications: ${current.label}`}
      >
        {current.icon} {channel.notify === "muted" ? "Muted" : channel.notify === "all" ? "All" : "Mentions"}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-30 mt-1 w-60 rounded-md border border-border bg-white py-1 shadow-lg">
            <p className="px-3 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Notify me about</p>
            {(Object.keys(NOTIFY_LABEL) as ChannelNotify[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => set.mutate(k)}
                className={cn("flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted", channel.notify === k && "bg-indigo-50 text-indigo-700")}
              >
                <span className="w-4 text-center">{NOTIFY_LABEL[k].icon}</span>
                <span>
                  <span className="block font-medium">{NOTIFY_LABEL[k].label}</span>
                  <span className="block text-[10px] text-muted-foreground">{NOTIFY_LABEL[k].hint}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Row 46: keep a message's pin state in sync in the channel and thread caches. */
function applyPin(qc: ReturnType<typeof useQueryClient>, channelId: string, p: { messageId: string; pinnedAt: string | null }) {
  const patch = (m: ChatMessage) => (m.id === p.messageId ? { ...m, pinnedAt: p.pinnedAt } : m);
  qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) => old.map(patch));
  qc.setQueriesData<ThreadData>({ queryKey: ["thread", channelId] }, (old) => (old ? { root: patch(old.root), replies: old.replies.map(patch) } : old));
  qc.invalidateQueries({ queryKey: ["pins", channelId] });
}

/** Mirrors message-delete.policy on the API: my own message within 24h, or anything if I moderate the channel. */
const OWN_DELETE_WINDOW_MS = 24 * 60 * 60 * 1000;
function canDelete(m: ChatMessage, meId: string, channel?: ChatChannel) {
  if (m.deleted) return false;
  if (channel?.canModerate) return true;
  return m.kind !== "system" && m.author.id === meId && Date.now() - new Date(m.createdAt).getTime() <= OWN_DELETE_WINDOW_MS;
}

/**
 * A message was deleted. A reply leaves its thread (and the parent's count);
 * a channel message disappears, or becomes a placeholder if its thread has replies.
 */
function applyDeleted(qc: ReturnType<typeof useQueryClient>, channelId: string, p: ChatMessageDeleted) {
  const tombstone = (m: ChatMessage): ChatMessage => ({ ...m, deleted: true, body: "", attachments: [], reactions: [], pinnedAt: null, task: null });
  qc.setQueryData<ChatMessage[]>(["messages", channelId], (old = []) => {
    if (p.parentMessageId) {
      return old
        .map((m) => (m.id === p.parentMessageId ? { ...m, replyCount: Math.max((m.replyCount ?? 1) - 1, 0) } : m))
        .filter((m) => !(m.deleted && !m.replyCount));
    }
    return old.flatMap((m) => (m.id !== p.messageId ? [m] : m.replyCount ? [tombstone(m)] : []));
  });
  qc.setQueriesData<ThreadData>({ queryKey: ["thread", channelId] }, (old) =>
    old ? { root: old.root.id === p.messageId ? tombstone(old.root) : old.root, replies: old.replies.filter((r) => r.id !== p.messageId) } : old,
  );
  qc.invalidateQueries({ queryKey: ["pins", channelId] });
  qc.invalidateQueries({ queryKey: ["channel-files", channelId] });
}

/** Row 46: the links under the channel name — brief, Figma, staging — plus an inline "add" form. */
function BookmarksBar({ channel }: { channel: ChatChannel }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["channels"] });
  const add = useMutation({
    mutationFn: () => api.addChannelBookmark(channel.id, { label, url }),
    onSuccess: () => {
      setLabel("");
      setUrl("");
      setAdding(false);
      refresh();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => api.removeChannelBookmark(channel.id, id), onSuccess: refresh });
  const bookmarks: ChannelBookmark[] = channel.bookmarks ?? [];
  if (!bookmarks.length && !adding && channel.type === "dm") return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border bg-[#fbfbfa] px-5 py-1.5 text-xs">
      {bookmarks.map((b) => (
        <span key={b.id} className="group/bm inline-flex items-center gap-1 rounded-full border border-border bg-white pl-2 pr-1 py-0.5 text-slate-700">
          <a href={b.url} target="_blank" rel="noreferrer" className="hover:text-indigo-700" title={b.url}>
            🔖 {b.label}
          </a>
          <button type="button" onClick={() => remove.mutate(b.id)} className="invisible rounded px-0.5 text-slate-400 hover:text-red-600 group-hover/bm:visible" title="Remove bookmark">
            ×
          </button>
        </span>
      ))}
      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim() && url.trim() && !add.isPending) add.mutate();
          }}
          className="flex items-center gap-1"
        >
          <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (e.g. Figma)" className="w-32 rounded-md border border-border px-2 py-0.5 text-xs outline-none focus:border-indigo-500" />
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" className="w-56 rounded-md border border-border px-2 py-0.5 text-xs outline-none focus:border-indigo-500" />
          <button type="submit" disabled={!label.trim() || !url.trim() || add.isPending} className="rounded-md bg-indigo-600 px-2 py-0.5 text-xs font-medium text-white disabled:opacity-40">
            Add
          </button>
          <button type="button" onClick={() => setAdding(false)} className="px-1 text-slate-400 hover:text-slate-700">
            ✕
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="rounded-full border border-dashed border-border px-2 py-0.5 text-slate-500 hover:bg-muted">
          + Bookmark
        </button>
      )}
    </div>
  );
}

/** Row 46: pinned messages, newest pin first. */
function PinsPanel({ channelId, meId, members, onUnpin, onClose }: { channelId: string; meId: string; members: ChatMember[]; onUnpin: (id: string) => void; onClose: () => void }) {
  const { data: pins = [], isLoading } = useQuery({ queryKey: ["pins", channelId], queryFn: () => api.getPinnedMessages(channelId) });
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-[#fbfbfa]">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-sm font-semibold">
          Pinned <span className="text-xs font-normal text-muted-foreground">{pins.length}</span>
        </span>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-muted" aria-label="Close pins">
          ✕
        </button>
      </header>
      <div className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : pins.length === 0 ? (
          <p className="pt-6 text-center text-sm text-muted-foreground">Nothing pinned yet. Hover a message and hit 📌 to keep it here.</p>
        ) : (
          pins.map((m) => (
            <div key={m.id} className="rounded-md border border-border bg-white px-2 py-1.5">
              <MessageRow m={{ ...m, pinnedAt: null }} meId={meId} members={members} compact />
              <div className="mt-1 flex justify-end">
                <button type="button" onClick={() => onUnpin(m.id)} className="text-[11px] text-slate-400 hover:text-red-600">
                  Unpin
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

/* ---------------- Row 49: search ---------------- */

type SearchFilters = { q: string; from: string; in: string; hasFile: boolean; after: string; before: string };
const EMPTY_FILTERS: SearchFilters = { q: "", from: "", in: "", hasFile: false, after: "", before: "" };

/**
 * Pull `from:name in:channel has:file after:2026-09-01 before:2026-09-30`
 * tokens out of the query box and resolve them against my people/channels.
 */
function parseSearchTokens(input: string, members: ChatMember[], channels: ChatChannel[], meId: string): SearchFilters {
  const f: SearchFilters = { ...EMPTY_FILTERS };
  const rest: string[] = [];
  for (const word of input.split(/\s+/)) {
    const m = /^(from|in|has|after|before):(.+)$/i.exec(word);
    if (!m) {
      if (word) rest.push(word);
      continue;
    }
    const key = m[1]!.toLowerCase();
    const val = m[2]!.replace(/^[@#]/, "").toLowerCase();
    if (key === "from") {
      const who = val === "me" ? members.find((x) => x.id === meId) : members.find((x) => x.name.toLowerCase().startsWith(val) || x.name.toLowerCase().split(" ").some((p) => p.startsWith(val)));
      if (who) f.from = who.id;
    } else if (key === "in") {
      const ch = channels.find((c) => c.type === "channel" && (c.name ?? "").toLowerCase().startsWith(val)) ?? channels.find((c) => c.type === "dm" && channelLabel(c, meId).toLowerCase().includes(val));
      if (ch) f.in = ch.id;
    } else if (key === "has") {
      if (val.startsWith("file") || val.startsWith("attach") || val.startsWith("image")) f.hasFile = true;
    } else if (key === "after" || key === "before") {
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) f[key] = val;
    }
  }
  f.q = rest.join(" ");
  return f;
}

function SearchPanel({ channels, meId, onClose }: { channels: ChatChannel[]; meId: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [chips, setChips] = useState<Omit<SearchFilters, "q">>({ from: "", in: "", hasFile: false, after: "", before: "" });
  const [debounced, setDebounced] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(input), 250);
    return () => clearTimeout(t);
  }, [input]);

  const members = useMemo(() => {
    const map = new Map<string, ChatMember>();
    for (const c of channels) for (const m of c.members) map.set(m.id, m);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [channels]);

  const tokens = useMemo(() => parseSearchTokens(debounced, members, channels, meId), [debounced, members, channels, meId]);
  const filters: SearchFilters = {
    q: tokens.q,
    from: chips.from || tokens.from,
    in: chips.in || tokens.in,
    hasFile: chips.hasFile || tokens.hasFile,
    after: chips.after || tokens.after,
    before: chips.before || tokens.before,
  };
  const active = Boolean(filters.q || filters.from || filters.in || filters.hasFile || filters.after || filters.before);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["chat-search", filters],
    queryFn: () => api.searchMessages(filters),
    enabled: active,
    placeholderData: (prev) => prev,
  });

  const sel = "rounded-md border border-border bg-white px-1.5 py-1 text-[11px] text-slate-700";

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-border bg-[#fbfbfa]">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-sm font-semibold">Search</span>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-muted" aria-label="Close search">
          ✕
        </button>
      </header>
      <div className="space-y-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 focus-within:ring-2 focus-within:ring-indigo-500/30">
          <span className="text-slate-400">🔍</span>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && onClose()}
            placeholder="Search messages… from:arfin in:design has:file after:2026-09-01"
            className="min-w-0 flex-1 text-sm outline-none"
          />
          {input && (
            <button type="button" onClick={() => setInput("")} className="text-slate-400 hover:text-slate-700" aria-label="Clear">
              ×
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <select value={chips.from} onChange={(e) => setChips({ ...chips, from: e.target.value })} className={sel} title="From">
            <option value="">From: anyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                From: {m.name}
              </option>
            ))}
          </select>
          <select value={chips.in} onChange={(e) => setChips({ ...chips, in: e.target.value })} className={sel} title="In">
            <option value="">In: all channels</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                In: {c.type === "dm" ? channelLabel(c, meId) : `#${c.name}`}
              </option>
            ))}
          </select>
          <label className={cn(sel, "flex cursor-pointer items-center gap-1")}>
            <input type="checkbox" checked={chips.hasFile} onChange={(e) => setChips({ ...chips, hasFile: e.target.checked })} className="h-3 w-3 accent-indigo-600" />
            has file
          </label>
          <input type="date" value={chips.after} onChange={(e) => setChips({ ...chips, after: e.target.value })} className={sel} title="After" />
          <input type="date" value={chips.before} onChange={(e) => setChips({ ...chips, before: e.target.value })} className={sel} title="Before" />
          {(chips.from || chips.in || chips.hasFile || chips.after || chips.before) && (
            <button type="button" onClick={() => setChips({ from: "", in: "", hasFile: false, after: "", before: "" })} className="text-[11px] text-indigo-600 hover:underline">
              Clear filters
            </button>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {!active ? (
          <p className="pt-8 text-center text-xs text-muted-foreground">
            Type to search every channel you're in.
            <br />
            Tokens: <code>from:name</code> <code>in:channel</code> <code>has:file</code> <code>after:YYYY-MM-DD</code> <code>before:YYYY-MM-DD</code>
          </p>
        ) : results.length === 0 ? (
          <p className="pt-8 text-center text-xs text-muted-foreground">{isFetching ? "Searching…" : "No messages match."}</p>
        ) : (
          <ul className="space-y-1">
            <li className="px-1 pb-1 text-[10px] uppercase tracking-wide text-muted-foreground">
              {results.length} result{results.length === 1 ? "" : "s"}
              {isFetching ? " · updating…" : ""}
            </li>
            {results.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    navigate({ to: "/chat/$channelId", params: { channelId: m.channel.id } });
                  }}
                  className="w-full rounded-md border border-border bg-white px-2.5 py-2 text-left hover:border-indigo-300"
                >
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span className="font-medium text-slate-700">{m.channel.type === "dm" ? "DM" : `#${m.channel.name}`}</span>
                    <span>{m.author.name}</span>
                    <span className="ml-auto">{new Date(m.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} {fmtTime(m.createdAt)}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-3 text-xs text-slate-800">
                    <Highlight text={m.body || (m.attachments?.length ? `📎 ${m.attachments.map((a) => a.filename).join(", ")}` : "")} q={filters.q} />
                  </p>
                  {m.parentMessageId && <span className="mt-0.5 block text-[10px] text-muted-foreground">↳ in a thread</span>}
                  {m.body && m.attachments && m.attachments.length > 0 && <span className="mt-0.5 block text-[10px] text-muted-foreground">📎 {m.attachments.length} file{m.attachments.length === 1 ? "" : "s"}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

/** Bold every occurrence of the query inside a result snippet. */
function Highlight({ text, q }: { text: string; q: string }) {
  if (!q.trim()) return <>{text}</>;
  const re = new RegExp(`(${escapeRe(q.trim())})`, "ig");
  return (
    <>
      {text.split(re).map((part, i) => (part.toLowerCase() === q.trim().toLowerCase() ? <mark key={i} className="rounded bg-yellow-100 px-0.5">{part}</mark> : <span key={i}>{part}</span>))}
    </>
  );
}

/* ---------------- Row 50: project activity lines ---------------- */

const EVENT_ICON: Record<string, string> = {
  task_completed: "✅",
  stage_changed: "🚩",
  milestone_reached: "🎯",
  doc_shared: "📄",
};

/** A compact grey line: "✅ Arfin completed PM-12 Fix login · 10:42". Links to the thing. */
function SystemLine({ m }: { m: ChatMessage }) {
  const icon = EVENT_ICON[m.meta?.type ?? ""] ?? "⚡";
  const link = m.meta?.link;
  const inner = (
    <>
      <span className="font-medium text-slate-700">{m.author.name.split(" ")[0]}</span> {m.body}
    </>
  );
  return (
    <div className="flex items-center gap-2 py-0.5 pl-1 text-xs text-muted-foreground">
      <span className="w-9 shrink-0 text-center">{icon}</span>
      <span className="min-w-0 truncate">
        {link ? (
          <Link to={link} className="hover:text-indigo-700 hover:underline">
            {inner}
          </Link>
        ) : (
          inner
        )}
      </span>
      <span className="shrink-0 text-[10px]">{fmtTime(m.createdAt)}</span>
    </div>
  );
}

/** Switch the project's activity feed on or off for everyone in the channel. */
function ActivityFeedToggle({ channel }: { channel: ChatChannel }) {
  const qc = useQueryClient();
  const set = useMutation({
    mutationFn: (enabled: boolean) => api.setActivityFeed(channel.id, enabled),
    onSuccess: ({ activityFeed }) => qc.setQueryData<ChatChannel[]>(["channels"], (old = []) => old.map((c) => (c.id === channel.id ? { ...c, activityFeed } : c))),
  });
  const on = channel.activityFeed !== false;
  return (
    <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 rounded-md border border-border bg-white px-2 py-1 text-[11px] text-slate-700">
      <input type="checkbox" checked={on} onChange={(e) => set.mutate(e.target.checked)} className="h-3 w-3 accent-indigo-600" />
      ⚡ Project activity feed {on ? "on" : "off"}
      <span className="text-muted-foreground">— task done, stage, milestone, doc events</span>
    </label>
  );
}
