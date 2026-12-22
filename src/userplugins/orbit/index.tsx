/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 el and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/* Orbit — your Discord universe, mapped. Local-only star map + memory search. */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { ApplicationCommandInputType } from "@api/Commands";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import {
    ChannelStore,
    GuildMemberStore,
    GuildStore,
    Modal,
    NavigationRouter,
    openModal,
    PresenceStore,
    RelationshipStore,
    showToast,
    TextInput,
    useEffect,
    useMemo,
    UserAffinitiesStore,
    useRef,
    UserStore,
    useState,
} from "@webpack/common";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

interface MemoryEvent {
    id: string;
    ts: number;
    authorId: string;
    authorName: string;
    channelId: string;
    channelName: string;
    guildId: string | null;
    guildName: string | null;
    content: string;
    hasLink: boolean;
    hasFile: boolean;
    hasImage: boolean;
    mentionsMe: boolean;
    isQuestion: boolean;
    isPromise: boolean;
    hasDate: boolean;
}

interface OrbitNode {
    kind: "person" | "server";
    id: string;
    name: string;
    sub: string;
    image: string | null;
    score: number;
    messages: number;
    mentions: number;
    links: number;
    files: number;
    lastSeen: number | null;
    firstSeen: number | null;
    isFriend?: boolean;
    friendSince?: string | null;
    affinity?: number | null;
    dmRank?: number | null;
    vcRank?: number | null;
    mutualGuilds?: string[];
    topChannels?: { name: string; count: number; }[];
    status?: string;
    activity?: string | null;
    daily: number[];
    recent: MemoryEvent[];
    streakDays: number;
    trend: number;
    x: number;
    y: number;
    r: number;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

const settings = definePluginSettings({
    trackMemory: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Remember messages this client receives (locally only) so Orbit can search them and rank your map. Nothing leaves your device.",
    },
    trackDMs: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Include direct messages in Orbit's local memory.",
    },
    retentionDays: {
        type: OptionType.NUMBER,
        default: 90,
        description: "Forget memories older than this many days.",
    },
    maxMemories: {
        type: OptionType.NUMBER,
        default: 8000,
        description: "Maximum number of remembered messages kept locally.",
    },
    maxNodes: {
        type: OptionType.NUMBER,
        default: 60,
        description: "Maximum people + servers drawn on the star map.",
    },
    animations: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Twinkling stars, floating nodes, and smooth pan/zoom. Turn off for a calmer, lighter map.",
    },
    showServers: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Draw servers as outer-ring stars, not just people.",
    },
});

/* ------------------------------------------------------------------ */
/* Local memory                                                        */
/* ------------------------------------------------------------------ */

const STORE_KEY = "OrbitMemoryV1";
const PAUSED_KEY = "OrbitPausedV1";
const LAST_OPEN_KEY = "OrbitLastOpenV1";
export const ORBIT_VERSION = "3.0.0";
let trackingPaused = false;
type LiveEvent = { type: "message" | "typing"; userId: string; guildId: string | null; };
const liveListeners = new Set<(e: LiveEvent) => void>();
function emitLive(e: LiveEvent) {
    liveListeners.forEach(fn => { try { fn(e); } catch { /* noop */ } });
}
let memory: MemoryEvent[] = [];
let memoryLoaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function pruneMemory() {
    const cutoff = Date.now() - Math.max(1, settings.store.retentionDays) * 86400000;
    memory = memory.filter(e => e.ts >= cutoff);
    const max = Math.max(100, settings.store.maxMemories);
    if (memory.length > max) memory = memory.slice(memory.length - max);
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        pruneMemory();
        DataStore.set(STORE_KEY, memory).catch(() => { /* local only, best effort */ });
    }, 1500);
}

async function loadMemory() {
    if (memoryLoaded) return;
    memoryLoaded = true;
    try { trackingPaused = Boolean(await DataStore.get<boolean>(PAUSED_KEY)); } catch { /* noop */ }
    try {
        const saved = await DataStore.get<MemoryEvent[]>(STORE_KEY);
        if (Array.isArray(saved)) {
            memory = saved;
            pruneMemory();
        }
    } catch { /* start fresh */ }
}

const LINK_RE = /https?:\/\/\S+/i;
const PROMISE_RE = /\b(i'?ll|i will|i'?m gonna|i am going to|promise|remind me|send (it|you)|bring|tomorrow|later today)\b/i;
const DATE_RE = /\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{1,2}[:.]\d{2}\s?(am|pm)?|\d{1,2}(st|nd|rd|th))\b/i;

function recordMessage(message: any) {
    if (trackingPaused || !settings.store.trackMemory || !message?.id || !message.author) return;
    const me = UserStore.getCurrentUser();
    if (!me) return;

    const channel = ChannelStore.getChannel(message.channel_id) as any;
    const isDM = !channel?.guild_id;
    if (isDM && !settings.store.trackDMs) return;
    if (message.author.bot) return;

    const content = String(message.content ?? "").slice(0, 500);
    const attachments = message.attachments ?? [];
    const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) as any : null;

    const event: MemoryEvent = {
        id: message.id,
        ts: message.timestamp ? new Date(message.timestamp).getTime() : Date.now(),
        authorId: message.author.id,
        authorName: message.author.global_name || message.author.username || "Unknown",
        channelId: message.channel_id,
        channelName: channel?.name || (isDM ? "DM" : "channel"),
        guildId: channel?.guild_id ?? null,
        guildName: guild?.name ?? null,
        content,
        hasLink: LINK_RE.test(content) || (message.embeds?.length ?? 0) > 0,
        hasFile: attachments.length > 0,
        hasImage: attachments.some((a: any) => String(a.content_type ?? "").startsWith("image/")),
        mentionsMe: (message.mentions ?? []).some((m: any) => m.id === me.id),
        isQuestion: content.includes("?"),
        isPromise: PROMISE_RE.test(content),
        hasDate: DATE_RE.test(content),
    };

    const existing = memory.findIndex(e => e.id === event.id);
    if (existing >= 0) memory[existing] = event;
    else memory.push(event);
    scheduleSave();
    if (event.authorId !== me.id) emitLive({ type: "message", userId: event.authorId, guildId: event.guildId });
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function hashCode(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967295;
}

function avatarUrl(user: any): string | null {
    if (!user) return null;
    try {
        const url = user.getAvatarURL?.(undefined, 128, true);
        if (url) return url;
    } catch { /* fall through */ }
    if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
    const idx = Number((BigInt(user.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

function guildIconUrl(guild: any): string | null {
    if (!guild?.icon) return null;
    const ext = String(guild.icon).startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${ext}?size=128`;
}

function timeAgo(ts: number | null): string {
    if (!ts) return "never seen yet";
    const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    if (d < 30) return `${d}d ago`;
    return new Date(ts).toLocaleDateString();
}

function initials(name: string): string {
    return name.split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() ?? "").join("") || "?";
}

/* ------------------------------------------------------------------ */
/* Building the universe                                               */
/* ------------------------------------------------------------------ */

function buildNodes(): { me: any; nodes: OrbitNode[]; } {
    const me: any = UserStore.getCurrentUser();
    const byAuthor = new Map<string, MemoryEvent[]>();
    const byGuild = new Map<string, MemoryEvent[]>();
    for (const e of memory) {
        if (!byAuthor.has(e.authorId)) byAuthor.set(e.authorId, []);
        byAuthor.get(e.authorId)!.push(e);
        if (e.guildId) {
            if (!byGuild.has(e.guildId)) byGuild.set(e.guildId, []);
            byGuild.get(e.guildId)!.push(e);
        }
    }

    const stats = (events: MemoryEvent[] = []) => ({
        messages: events.length,
        mentions: events.filter(e => e.mentionsMe).length,
        links: events.filter(e => e.hasLink).length,
        files: events.filter(e => e.hasFile).length,
        lastSeen: events.length ? Math.max(...events.map(e => e.ts)) : null,
        firstSeen: events.length ? Math.min(...events.map(e => e.ts)) : null,
    });

    const dailyOf = (events: MemoryEvent[] = []) => {
        const days = new Array(14).fill(0);
        const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
        for (const e of events) {
            const dayIndex = 13 - Math.floor((startOfToday.getTime() + 86400000 - 1 - e.ts) / 86400000);
            if (dayIndex >= 0 && dayIndex < 14) days[dayIndex]++;
        }
        return days;
    };

    const streakOf = (events: MemoryEvent[] = []) => {
        if (!events.length) return 0;
        const days = new Set(events.map(e => new Date(e.ts).toDateString()));
        let streak = 0;
        const cursor = new Date();
        if (!days.has(cursor.toDateString())) cursor.setDate(cursor.getDate() - 1);
        while (days.has(cursor.toDateString())) {
            streak++;
            cursor.setDate(cursor.getDate() - 1);
        }
        return streak;
    };

    const trendOf = (events: MemoryEvent[] = []) => {
        const now = Date.now();
        const last7 = events.filter(e => now - e.ts < 7 * 86400000).length;
        const prev7 = events.filter(e => now - e.ts >= 7 * 86400000 && now - e.ts < 14 * 86400000).length;
        return last7 - prev7;
    };

    const enrich = (events: MemoryEvent[] = []) => ({
        daily: dailyOf(events),
        recent: [...events].sort((a, b) => b.ts - a.ts).slice(0, 5),
        streakDays: streakOf(events),
        trend: trendOf(events),
    });

    const topChannels = (events: MemoryEvent[] = []) => {
        const counts = new Map<string, number>();
        for (const e of events) {
            const label = e.guildName ? `#${e.channelName} · ${e.guildName}` : e.channelName;
            counts.set(label, (counts.get(label) ?? 0) + 1);
        }
        return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
            .map(([name, count]) => ({ name, count }));
    };

    /* People: friends + affinities + anyone in memory */
    const peopleIds = new Set<string>();
    try { RelationshipStore.getFriendIDs().forEach(id => peopleIds.add(id)); } catch { /* noop */ }
    let affinities: any[] = [];
    try { affinities = UserAffinitiesStore.getUserAffinities() ?? []; } catch { /* noop */ }
    affinities.slice(0, 80).forEach(a => peopleIds.add(a.otherUserId));
    byAuthor.forEach((_, id) => peopleIds.add(id));
    if (me) peopleIds.delete(me.id);

    const people: OrbitNode[] = [];
    for (const id of peopleIds) {
        let user: any = null;
        try { user = UserStore.getUser(id); } catch { /* noop */ }
        const events = byAuthor.get(id) ?? [];
        if (!user && !events.length) continue;
        try { if (RelationshipStore.isBlockedOrIgnored(id)) continue; } catch { /* noop */ }
        if (user?.bot) continue;

        let affinity: any = null;
        try { affinity = UserAffinitiesStore.getUserAffinity(id); } catch { /* noop */ }
        const isFriend = (() => { try { return RelationshipStore.isFriend(id); } catch { return false; } })();
        const s = stats(events);
        const score =
            (affinity?.communicationProbability ?? 0) * 120 +
            (isFriend ? 30 : 0) +
            Math.log1p(s.messages) * 14 +
            s.mentions * 4 +
            (s.lastSeen && Date.now() - s.lastSeen < 86400000 ? 10 : 0);

        let mutualGuilds: string[] = [];
        try {
            mutualGuilds = (GuildMemberStore.memberOf(id) ?? [])
                .map(gid => (GuildStore.getGuild(gid) as any)?.name)
                .filter(Boolean)
                .slice(0, 8);
        } catch { /* noop */ }

        people.push({
            kind: "person",
            id,
            name: user?.globalName || user?.global_name || user?.username || events[0]?.authorName || "Unknown",
            sub: user?.username ? `@${user.username}` : "person",
            image: avatarUrl(user),
            score,
            ...s,
            isFriend,
            friendSince: (() => { try { return RelationshipStore.getSince(id) || null; } catch { return null; } })(),
            affinity: affinity?.communicationProbability ?? null,
            dmRank: affinity?.dmRank ?? null,
            vcRank: affinity?.vcRank ?? null,
            mutualGuilds,
            status: (() => { try { return PresenceStore.getStatus(id) ?? "offline"; } catch { return "offline"; } })(),
            activity: (() => {
                try {
                    const a: any = PresenceStore.getPrimaryActivity(id);
                    return a?.name ? String(a.name) : null;
                } catch { return null; }
            })(),
            topChannels: topChannels(events),
            ...enrich(events),
            x: 0, y: 0, r: 16,
        });
    }

    /* Servers */
    const servers: OrbitNode[] = [];
    if (settings.store.showServers) {
        let guilds: any[] = [];
        try { guilds = GuildStore.getGuildsArray() ?? []; } catch { /* noop */ }
        for (const guild of guilds) {
            const events = byGuild.get(guild.id) ?? [];
            const s = stats(events);
            servers.push({
                kind: "server",
                id: guild.id,
                name: guild.name,
                sub: "server",
                image: guildIconUrl(guild),
                score: Math.log1p(s.messages) * 16 + s.mentions * 4 + 8,
                ...s,
                topChannels: topChannels(events),
                ...enrich(events),
                x: 0, y: 0, r: 20,
            });
        }
    }

    people.sort((a, b) => b.score - a.score);
    servers.sort((a, b) => b.score - a.score);

    const maxNodes = Math.max(10, settings.store.maxNodes);
    const keptPeople = people.slice(0, Math.ceil(maxNodes * 0.72));
    const keptServers = servers.slice(0, Math.max(0, maxNodes - keptPeople.length));
    const nodes = [...keptPeople, ...keptServers];

    /* Layout: deterministic spiral rings. People inner, servers outer. */
    const W = 920, H = 620, cx = W / 2, cy = H / 2;
    const place = (list: OrbitNode[], inner: number, outer: number) => {
        const maxScore = Math.max(1, ...list.map(n => n.score));
        list.forEach((node, i) => {
            const t = list.length <= 1 ? 0 : i / (list.length - 1);
            const radius = inner + (outer - inner) * Math.pow(t, 0.72);
            const angle = hashCode(node.id) * Math.PI * 2 + i * 2.399963; // golden angle spread
            node.x = cx + Math.cos(angle) * radius * 1.28;
            node.y = cy + Math.sin(angle) * radius * 0.82;
            node.r = (node.kind === "server" ? 17 : 13) + (node.score / maxScore) * 13;
        });
    };
    place(keptPeople, 78, 238);
    place(keptServers, 252, 292);

    // Gentle collision relaxation so stars never sit on top of each other.
    for (let iter = 0; iter < 90; iter++) {
        let moved = false;
        for (let i = 0; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) {
                const a = nodes[i], b = nodes[j];
                const dx = b.x - a.x, dy = b.y - a.y;
                const dist = Math.hypot(dx, dy) || 0.01;
                const min = a.r + b.r + 14;
                if (dist < min) {
                    const push = (min - dist) / 2;
                    const ux = dx / dist, uy = dy / dist;
                    a.x -= ux * push; a.y -= uy * push;
                    b.x += ux * push; b.y += uy * push;
                    moved = true;
                }
            }
            const n = nodes[i];
            n.x = Math.min(W - n.r - 8, Math.max(n.r + 8, n.x));
            n.y = Math.min(H - n.r - 22, Math.max(n.r + 8, n.y));
            // Keep the center clear for "you".
            const dcx = n.x - cx, dcy = n.y - cy;
            const dc = Math.hypot(dcx, dcy) || 0.01;
            if (dc < 86) {
                n.x = cx + (dcx / dc) * 86;
                n.y = cy + (dcy / dc) * 86;
            }
        }
        if (!moved) break;
    }

    return { me, nodes };
}

/* ------------------------------------------------------------------ */
/* Memory search                                                       */
/* ------------------------------------------------------------------ */

type Shelf = "all" | "links" | "files" | "questions" | "mentions" | "promises" | "dates";

function searchMemory(query: string, shelf: Shelf): MemoryEvent[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return memory
        .filter(e => {
            if (shelf === "links" && !e.hasLink) return false;
            if (shelf === "files" && !e.hasFile) return false;
            if (shelf === "questions" && !e.isQuestion) return false;
            if (shelf === "mentions" && !e.mentionsMe) return false;
            if (shelf === "promises" && !e.isPromise) return false;
            if (shelf === "dates" && !e.hasDate) return false;
            const hay = `${e.content} ${e.authorName} ${e.channelName} ${e.guildName ?? ""}`.toLowerCase();
            return tokens.every(t => {
                if (t === "has:link") return e.hasLink;
                if (t === "has:file") return e.hasFile;
                if (t === "has:image") return e.hasImage;
                if (t.startsWith("from:")) return e.authorName.toLowerCase().includes(t.slice(5));
                if (t.startsWith("in:")) return `${e.channelName} ${e.guildName ?? ""}`.toLowerCase().includes(t.slice(3));
                return hay.includes(t);
            });
        })
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 80);
}

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

const OrbitIcon: IconComponent = ({ width = 20, height = 20, className }) => (
    <svg width={width} height={height} viewBox="0 0 24 24" fill="none" className={className} aria-label="Orbit">
        <circle cx="12" cy="12" r="3.2" fill="currentColor" />
        <ellipse cx="12" cy="12" rx="10" ry="4.4" stroke="currentColor" strokeWidth="1.6" transform="rotate(-24 12 12)" />
        <circle cx="20.4" cy="7.6" r="1.9" fill="currentColor" />
    </svg>
);

const SHELVES: { id: Shelf; label: string; }[] = [
    { id: "all", label: "All memories" },
    { id: "links", label: "Links" },
    { id: "files", label: "Files" },
    { id: "questions", label: "Questions" },
    { id: "mentions", label: "Mentions of you" },
    { id: "promises", label: "Promises" },
    { id: "dates", label: "Dates" },
];

const ORBIT_CSS = `
@keyframes orbitTwinkle { 0%,100% { opacity: .25; } 50% { opacity: 1; } }
@keyframes orbitPulse { 0% { transform: scale(1); opacity: .55; } 100% { transform: scale(1.9); opacity: 0; } }
@keyframes orbitSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes orbitSpinRev { from { transform: rotate(360deg); } to { transform: rotate(0deg); } }
@keyframes orbitFloat { 0%,100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }
@keyframes orbitIn { from { opacity: 0; transform: scale(.4); } to { opacity: 1; transform: scale(1); } }
@keyframes orbitDash { to { stroke-dashoffset: -28; } }
@keyframes orbitShoot { 0% { transform: translate(0,0); opacity: 0; } 4% { opacity: 1; } 14% { transform: translate(-340px, 150px); opacity: 0; } 100% { transform: translate(-340px, 150px); opacity: 0; } }
@keyframes orbitGlowText { 0%,100% { text-shadow: 0 0 18px rgba(139,155,255,.65); } 50% { text-shadow: 0 0 30px rgba(255,209,102,.8); } }
.orbit-anim .orbit-star { animation: orbitTwinkle 3.4s ease-in-out infinite; }
.orbit-anim .orbit-ring-a { transform-origin: 460px 310px; animation: orbitSpin 90s linear infinite; }
.orbit-anim .orbit-ring-b { transform-origin: 460px 310px; animation: orbitSpinRev 130s linear infinite; }
.orbit-anim .orbit-node-in { transform-box: fill-box; transform-origin: center; animation: orbitIn .55s cubic-bezier(.2,1.4,.4,1) both; }
.orbit-anim .orbit-float { animation: orbitFloat 5s ease-in-out infinite; }
.orbit-anim .orbit-constellation { animation: orbitDash 2.6s linear infinite; }
.orbit-anim .orbit-shoot { animation: orbitShoot 9s ease-in infinite; }
.orbit-anim .orbit-core-pulse { transform-box: fill-box; transform-origin: center; animation: orbitPulse 2.8s ease-out infinite; }
.orbit-card { transition: transform .16s ease, background .16s ease, border-color .16s ease; }
.orbit-card:hover { transform: translateY(-1px); background: rgba(88,101,242,.16) !important; border-color: rgba(255,209,102,.55) !important; }
.orbit-chip { transition: all .16s ease; }
.orbit-chip:hover { transform: translateY(-1px); border-color: rgba(255,209,102,.7) !important; }
.orbit-hero-title { animation: orbitGlowText 4s ease-in-out infinite; }
@keyframes orbitSupernova { 0% { transform: scale(.3); opacity: 1; } 100% { transform: scale(3.4); opacity: 0; } }
@keyframes orbitTyping { 0%,100% { transform: scale(1); opacity: .5; } 50% { transform: scale(1.35); opacity: 1; } }
.orbit-anim .orbit-supernova { transform-box: fill-box; transform-origin: center; animation: orbitSupernova 1.6s ease-out both; }
.orbit-anim .orbit-typing-ring { transform-box: fill-box; transform-origin: center; animation: orbitTyping 1.1s ease-in-out infinite; }
`;

type KindFilter = "all" | "person" | "server";

const OrbitModal = ErrorBoundary.wrap(function OrbitModal({ modalProps }: { modalProps: any; }) {
    const [, force] = useState(0);
    const [query, setQuery] = useState("");
    const [shelf, setShelf] = useState<Shelf>("all");
    const [view, setView] = useState<"map" | "memory">("map");
    const [kindFilter, setKindFilter] = useState<KindFilter>("all");
    const [activeDays, setActiveDays] = useState<number>(0); // 0 = all time
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [hoverId, setHoverId] = useState<string | null>(null);
    const [focusId, setFocusId] = useState<string | null>(null);
    const [bursts, setBursts] = useState<{ key: number; nodeId: string; }[]>([]);
    const [typingIds, setTypingIds] = useState<Set<string>>(new Set());
    const [paused, setPaused] = useState(trackingPaused);
    const [sinceLastOpen, setSinceLastOpen] = useState<number | null>(null);
    const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
    const target = useRef({ x: 0, y: 0, k: 1 });
    const raf = useRef<number | null>(null);
    const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean; } | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);
    const animated = settings.store.animations;

    useEffect(() => {
        loadMemory().then(async () => {
            setPaused(trackingPaused);
            try {
                const prev = await DataStore.get<number>(LAST_OPEN_KEY);
                if (prev) setSinceLastOpen(prev);
                await DataStore.set(LAST_OPEN_KEY, Date.now());
            } catch { /* noop */ }
            force(n => n + 1);
        });
        const onLive = (e: LiveEvent) => {
            if (e.type === "message") {
                const key = Date.now() + Math.random();
                const nodeId = e.userId;
                setBursts(b => [...b.slice(-5), { key, nodeId }]);
                setTimeout(() => setBursts(b => b.filter(x => x.key !== key)), 1700);
                force(n => n + 1);
            } else {
                setTypingIds(prev => new Set(prev).add(e.userId));
                setTimeout(() => setTypingIds(prev => {
                    const next = new Set(prev);
                    next.delete(e.userId);
                    return next;
                }), 8000);
            }
        };
        liveListeners.add(onLive);
        return () => { liveListeners.delete(onLive); };
    }, []);
    useEffect(() => () => { if (raf.current) cancelAnimationFrame(raf.current); }, []);

    const glide = () => {
        if (raf.current) return;
        const step = () => {
            raf.current = null;
            setTransform(cur => {
                const t = target.current;
                const next = {
                    x: cur.x + (t.x - cur.x) * 0.22,
                    y: cur.y + (t.y - cur.y) * 0.22,
                    k: cur.k + (t.k - cur.k) * 0.22,
                };
                if (Math.abs(t.x - next.x) + Math.abs(t.y - next.y) + Math.abs(t.k - next.k) * 100 > 0.4) {
                    raf.current = requestAnimationFrame(step);
                }
                return next;
            });
        };
        raf.current = requestAnimationFrame(step);
    };

    const flyTo = (node: OrbitNode, zoom = 1.65) => {
        target.current = { k: zoom, x: 460 - node.x * zoom, y: 310 - node.y * zoom };
        glide();
    };

    const { me, nodes } = useMemo(() => buildNodes(), [memory.length, view, bursts.length]);
    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return nodes.filter(n => {
            if (kindFilter !== "all" && n.kind !== kindFilter) return false;
            if (q && view === "map" && !n.name.toLowerCase().includes(q) && !n.sub.toLowerCase().includes(q)) return false;
            return true;
        });
    }, [nodes, query, view, kindFilter]);

    const focusNeighbors = useMemo(() => {
        if (!focusId) return null;
        const focus = nodes.find(n => n.id === focusId);
        if (!focus) return null;
        const keep = new Set<string>([focusId]);
        for (const n of nodes) {
            if (focus.kind === "person" && n.kind === "server" && focus.mutualGuilds?.includes(n.name)) keep.add(n.id);
            if (focus.kind === "person" && n.kind === "person" && n.mutualGuilds?.some(g => focus.mutualGuilds?.includes(g))) keep.add(n.id);
            if (focus.kind === "server" && n.kind === "person" && n.mutualGuilds?.includes(focus.name)) keep.add(n.id);
        }
        return keep;
    }, [focusId, nodes]);

    const isDimmed = (n: OrbitNode) =>
        (activeDays > 0 && (!n.lastSeen || Date.now() - n.lastSeen > activeDays * 86400000)) ||
        (focusNeighbors !== null && !focusNeighbors.has(n.id));

    const selected = nodes.find(n => n.id === selectedId) ?? visible.find(n => !isDimmed(n)) ?? visible[0] ?? null;
    const hovered = nodes.find(n => n.id === hoverId) ?? null;
    const results = useMemo(() => searchMemory(query, shelf), [query, shelf, memory.length, view]);

    const insights = useMemo(() => {
        const people = nodes.filter(n => n.kind === "person");
        const servers = nodes.filter(n => n.kind === "server");
        const closest = people[0] ?? null;
        const rising = [...people].filter(n => n.trend > 2).sort((a, b) => b.trend - a.trend)[0] ?? null;
        const quiet = people.filter(n => n.isFriend && n.lastSeen && Date.now() - n.lastSeen > 14 * 86400000)
            .sort((a, b) => (a.lastSeen ?? 0) - (b.lastSeen ?? 0))[0] ?? null;
        const homeServer = [...servers].sort((a, b) => b.messages - a.messages)[0] ?? null;
        return { closest, rising, quiet, homeServer };
    }, [nodes]);

    const constellations = useMemo(() => {
        const people = visible.filter(n => n.kind === "person" && n.mutualGuilds?.length);
        const links: { a: OrbitNode; b: OrbitNode; shared: number; }[] = [];
        for (let i = 0; i < people.length; i++) {
            for (let j = i + 1; j < people.length; j++) {
                const shared = people[i].mutualGuilds!.filter(g => people[j].mutualGuilds!.includes(g)).length;
                if (shared >= 2) links.push({ a: people[i], b: people[j], shared });
            }
        }
        return links.sort((x, y) => y.shared - x.shared).slice(0, 26);
    }, [visible]);

    const jumpTo = (e: MemoryEvent) => {
        modalProps.onClose();
        NavigationRouter.transitionTo(`/channels/${e.guildId ?? "@me"}/${e.channelId}/${e.id}`);
    };

    const openNode = (node: OrbitNode) => {
        modalProps.onClose();
        if (node.kind === "server") {
            NavigationRouter.transitionToGuild(node.id);
        } else {
            const dmId = ChannelStore.getDMFromUserId(node.id);
            if (dmId) NavigationRouter.transitionTo(`/channels/@me/${dmId}`);
            else showToast({ text: "No DM open with this person yet — Orbit kept you here.", variant: "critical" });
        }
    };

    const exportPng = () => {
        try {
            const svg = svgRef.current;
            if (!svg) return;
            const xml = new XMLSerializer().serializeToString(svg);
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement("canvas");
                canvas.width = 1840; canvas.height = 1240;
                const ctx = canvas.getContext("2d")!;
                ctx.fillStyle = "#070a18";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                const a = document.createElement("a");
                a.download = "my-orbit.png";
                a.href = canvas.toDataURL("image/png");
                a.click();
            };
            img.onerror = () => showToast({ text: "Export failed in this client — screenshot the map instead.", variant: "critical" });
            img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
        } catch {
            showToast({ text: "Export failed in this client — screenshot the map instead.", variant: "critical" });
        }
    };

    const wipe = async () => {
        memory = [];
        await DataStore.del(STORE_KEY).catch(() => { });
        force(n => n + 1);
        showToast({ text: "Orbit memory wiped. Your map now uses friends + affinity only.", variant: "success" });
    };

    const chip = (active: boolean): React.CSSProperties => ({
        padding: "5px 11px", borderRadius: 999, cursor: "pointer", fontSize: 12, fontWeight: 600,
        border: "1px solid rgba(148,163,255,.35)",
        background: active ? "linear-gradient(135deg,#5865f2,#8b5cf6)" : "rgba(88,101,242,.12)",
        color: active ? "#fff" : "#c7cdf5",
        boxShadow: active ? "0 4px 16px rgba(88,101,242,.45)" : "none",
    });

    const W = 920, H = 620, cx = W / 2, cy = H / 2;
    const stars = useMemo(() => Array.from({ length: 170 }, (_, i) => ({
        x: hashCode("star-x-" + i) * W,
        y: hashCode("star-y-" + i) * H,
        r: 0.6 + hashCode("star-r-" + i) * 1.6,
        o: 0.25 + hashCode("star-o-" + i) * 0.65,
        delay: (hashCode("star-d-" + i) * 3.4).toFixed(2) + "s",
    })), []);

    const catchUp = useMemo(() => {
        if (!sinceLastOpen) return null;
        const fresh = memory.filter(e => e.ts > sinceLastOpen);
        if (!fresh.length) return null;
        return {
            total: fresh.length,
            mentions: fresh.filter(e => e.mentionsMe).length,
            questions: fresh.filter(e => e.isQuestion && e.mentionsMe).length,
            links: fresh.filter(e => e.hasLink).length,
            promises: fresh.filter(e => e.isPromise).length,
        };
    }, [sinceLastOpen, memory.length]);

    const selectedCatchUp = useMemo(() => {
        if (!sinceLastOpen || !selected) return null;
        const fresh = selected.recent.filter(e => e.ts > sinceLastOpen);
        const all = memory.filter(e => e.ts > sinceLastOpen && (selected.kind === "person" ? e.authorId === selected.id : e.guildId === selected.id));
        if (!all.length) return null;
        return {
            total: all.length,
            links: all.filter(e => e.hasLink).length,
            questions: all.filter(e => e.isQuestion).length,
            mentions: all.filter(e => e.mentionsMe).length,
            latest: [...all].sort((a, b) => b.ts - a.ts)[0],
            freshCount: fresh.length,
        };
    }, [sinceLastOpen, selected, memory.length]);

    const togglePaused = async () => {
        trackingPaused = !trackingPaused;
        setPaused(trackingPaused);
        await DataStore.set(PAUSED_KEY, trackingPaused).catch(() => { });
        showToast({
            text: trackingPaused ? "Orbit memory paused. Nothing new will be remembered." : "Orbit memory resumed.",
            variant: "success",
        });
    };

    const exportMemory = () => {
        const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), version: ORBIT_VERSION, memories: memory }, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "orbit-memory.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    };

    const statusColor = (status?: string) =>
        status === "online" ? "#23a55a" : status === "idle" ? "#f0b232" : status === "dnd" ? "#f23f43" : "#80848e";

    const maxScore = Math.max(1, ...nodes.map(n => n.score));
    const shelfCount = (id: Shelf) => id === "all" ? memory.length : searchMemory("", id).length;

    const insightCard = (label: string, node: OrbitNode | null, note: string, emoji: string) => node && (
        <button
            key={label}
            className="orbit-card"
            onClick={() => { setSelectedId(node.id); setView("map"); flyTo(node); }}
            style={{
                flex: "1 1 150px", textAlign: "left", cursor: "pointer", borderRadius: 14, padding: "10px 12px",
                background: "linear-gradient(145deg, rgba(88,101,242,.16), rgba(139,92,246,.08))",
                border: "1px solid rgba(148,163,255,.28)", color: "inherit",
            }}
        >
            <div style={{ fontSize: 11, letterSpacing: 0.6, textTransform: "uppercase", color: "#9aa3c7", fontWeight: 700 }}>
                {emoji} {label}
            </div>
            <div style={{ fontSize: 15, fontWeight: 800, marginTop: 3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {node.name}
            </div>
            <div style={{ fontSize: 12, color: "#aab4e8" }}>{note}</div>
        </button>
    );

    const sparkline = (daily: number[]) => {
        const max = Math.max(1, ...daily);
        const pts = daily.map((v, i) => `${(i / 13) * 248},${34 - (v / max) * 30}`).join(" ");
        return (
            <svg viewBox="0 0 248 38" style={{ width: "100%", height: 38, display: "block" }}>
                <polyline points={`0,38 ${pts} 248,38`} fill="rgba(88,101,242,.25)" stroke="none" />
                <polyline points={pts} fill="none" stroke="#8b9bff" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </svg>
        );
    };

    return (
        <Modal
            {...modalProps}
            size="xxl"
            title="Orbit"
            subtitle="Your Discord universe, mapped — closer & brighter means you interact more. Everything is stored only on this device."
            actions={[
                { text: "Export map PNG", variant: "secondary", onClick: exportPng },
                { text: "Close", variant: "primary", onClick: modalProps.onClose },
            ]}
        >
            <style>{ORBIT_CSS}</style>
            <div className={animated ? "orbit-anim" : ""} style={{ display: "flex", flexDirection: "column", gap: 12, minHeight: "72vh" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <div className="orbit-hero-title" style={{
                        fontSize: 22, fontWeight: 900, letterSpacing: 0.4,
                        background: "linear-gradient(90deg,#fff,#a5b4fc 55%,#ffd166)",
                        WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
                    }}>
                        ✦ ORBIT
                    </div>
                    <div style={{ flex: "1 1 260px" }}>
                        <TextInput
                            value={query}
                            onChange={(v: string) => setQuery(v)}
                            placeholder={view === "map" ? "Search people & servers…" : "Try: link karim gpu · has:file raid · from:saif"}
                        />
                    </div>
                    <button className="orbit-chip" style={chip(view === "map")} onClick={() => setView("map")}>Star map</button>
                    <button className="orbit-chip" style={chip(view === "memory")} onClick={() => setView("memory")}>Memory</button>
                    <button className="orbit-chip" style={chip(paused)} onClick={togglePaused}>
                        {paused ? "▶ Resume memory" : "⏸ Pause memory"}
                    </button>
                    <span style={{ fontSize: 12, color: "#9aa3c7" }}>
                        {nodes.filter(n => n.kind === "person").length} people · {nodes.filter(n => n.kind === "server").length} servers · {memory.length} memories · v{ORBIT_VERSION}
                    </span>
                </div>

                {view === "map" && catchUp && (
                    <div style={{
                        borderRadius: 14, padding: "10px 14px", fontSize: 13,
                        background: "linear-gradient(90deg, rgba(255,209,102,.16), rgba(88,101,242,.14))",
                        border: "1px solid rgba(255,209,102,.4)", color: "#f5ecd2",
                    }}>
                        ✨ <b>Since you last opened Orbit:</b> {catchUp.total} messages seen
                        {catchUp.mentions ? ` · ${catchUp.mentions} mentions of you` : ""}
                        {catchUp.questions ? ` · ${catchUp.questions} questions for you` : ""}
                        {catchUp.links ? ` · ${catchUp.links} links` : ""}
                        {catchUp.promises ? ` · ${catchUp.promises} promises` : ""}
                    </div>
                )}

                {view === "map" && (
                    <>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {insightCard("Closest star", insights.closest, insights.closest ? `gravity ${Math.round(insights.closest.score)} · ${timeAgo(insights.closest.lastSeen)}` : "", "☀️")}
                            {insightCard("Rising star", insights.rising, insights.rising ? `+${insights.rising.trend} messages this week` : "", "🚀")}
                            {insightCard("Home server", insights.homeServer, insights.homeServer ? `${insights.homeServer.messages} messages seen` : "", "🏠")}
                            {insightCard("Quiet friend", insights.quiet, insights.quiet ? `last seen ${timeAgo(insights.quiet.lastSeen)} — say hi?` : "", "🌙")}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            {(["all", "person", "server"] as KindFilter[]).map(k => (
                                <button key={k} className="orbit-chip" style={chip(kindFilter === k)} onClick={() => setKindFilter(k)}>
                                    {k === "all" ? "Everyone" : k === "person" ? "People" : "Servers"}
                                </button>
                            ))}
                            <span style={{ width: 10 }} />
                            {[{ d: 0, label: "All time" }, { d: 1, label: "Active today" }, { d: 7, label: "This week" }, { d: 30, label: "This month" }].map(o => (
                                <button key={o.d} className="orbit-chip" style={chip(activeDays === o.d)} onClick={() => setActiveDays(o.d)}>
                                    {o.label}
                                </button>
                            ))}
                            {focusId && (
                                <button className="orbit-chip" style={chip(true)} onClick={() => { setFocusId(null); target.current = { x: 0, y: 0, k: 1 }; glide(); }}>
                                    ✕ Exit focus
                                </button>
                            )}
                            {query.trim() && visible[0] && (
                                <button className="orbit-chip" style={chip(false)} onClick={() => { setSelectedId(visible[0].id); flyTo(visible[0]); }}>
                                    🚀 Fly to {visible[0].name}
                                </button>
                            )}
                            <span style={{ marginLeft: "auto", fontSize: 11, color: "#8b93b8" }}>
                                dashed lines = people who share your servers
                            </span>
                        </div>
                    </>
                )}

                {view === "memory" && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {SHELVES.map(s => (
                            <button key={s.id} className="orbit-chip" style={chip(shelf === s.id)} onClick={() => setShelf(s.id)}>
                                {s.label} · {shelfCount(s.id)}
                            </button>
                        ))}
                        <button className="orbit-chip" style={{ ...chip(false), marginLeft: "auto" }} onClick={exportMemory}>
                            Export memory JSON
                        </button>
                        <button className="orbit-chip" style={{ ...chip(false), color: "#ff9d9d", borderColor: "rgba(255,120,120,.4)" }} onClick={wipe}>
                            Wipe memory
                        </button>
                    </div>
                )}

                {view === "map" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 308px", gap: 12, flex: 1 }}>
                        <div style={{
                            position: "relative", borderRadius: 18, overflow: "hidden",
                            background: "radial-gradient(900px 520px at 50% 42%, #1b2560 0%, #0a0f2b 48%, #04061a 100%)",
                            border: "1px solid rgba(148,163,255,.3)", minHeight: 520,
                            boxShadow: "inset 0 0 90px rgba(88,101,242,.22), 0 18px 50px rgba(0,0,0,.35)",
                        }}>
                            <svg
                                ref={svgRef}
                                viewBox={`0 0 ${W} ${H}`}
                                style={{ width: "100%", height: "100%", display: "block", cursor: drag.current ? "grabbing" : "grab", touchAction: "none" }}
                                onWheel={(e: any) => {
                                    e.preventDefault();
                                    target.current.k = Math.min(2.8, Math.max(0.5, target.current.k * (e.deltaY < 0 ? 1.12 : 0.89)));
                                    glide();
                                }}
                                onPointerDown={(e: any) => {
                                    drag.current = { x: e.clientX, y: e.clientY, tx: target.current.x, ty: target.current.y, moved: false };
                                }}
                                onPointerMove={(e: any) => {
                                    if (!drag.current) return;
                                    const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
                                    if (Math.abs(dx) + Math.abs(dy) > 4) drag.current.moved = true;
                                    target.current.x = drag.current.tx + dx;
                                    target.current.y = drag.current.ty + dy;
                                    glide();
                                }}
                                onPointerUp={() => { setTimeout(() => { drag.current = null; }, 0); }}
                                onDoubleClick={() => { target.current = { x: 0, y: 0, k: 1 }; glide(); }}
                            >
                                <defs>
                                    <radialGradient id="orbit-core">
                                        <stop offset="0%" stopColor="#fff7d6" />
                                        <stop offset="45%" stopColor="#ffd166" />
                                        <stop offset="100%" stopColor="#ff7a1a" stopOpacity="0.12" />
                                    </radialGradient>
                                    <radialGradient id="orbit-nebula-a">
                                        <stop offset="0%" stopColor="#7c3aed" stopOpacity="0.34" />
                                        <stop offset="100%" stopColor="#7c3aed" stopOpacity="0" />
                                    </radialGradient>
                                    <radialGradient id="orbit-nebula-b">
                                        <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.28" />
                                        <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0" />
                                    </radialGradient>
                                    <linearGradient id="orbit-shoot-grad" x1="0" y1="0" x2="1" y2="0">
                                        <stop offset="0%" stopColor="#fff" stopOpacity="0" />
                                        <stop offset="100%" stopColor="#fff" />
                                    </linearGradient>
                                    {visible.map(n => (
                                        <clipPath key={"clip-" + n.id} id={"orbit-clip-" + n.id}>
                                            <circle cx={n.x} cy={n.y} r={n.r} />
                                        </clipPath>
                                    ))}
                                </defs>

                                <rect x={0} y={0} width={W} height={H} fill="#05071a" />
                                <ellipse cx={240} cy={150} rx={340} ry={190} fill="url(#orbit-nebula-a)" />
                                <ellipse cx={700} cy={470} rx={380} ry={210} fill="url(#orbit-nebula-b)" />
                                <ellipse cx={760} cy={110} rx={240} ry={130} fill="url(#orbit-nebula-a)" opacity={0.6} />

                                <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
                                    {stars.map((s, i) => (
                                        <circle key={i} className="orbit-star" cx={s.x} cy={s.y} r={s.r} fill="#dbe4ff" opacity={s.o}
                                            style={{ animationDelay: s.delay }} />
                                    ))}

                                    <g className="orbit-shoot">
                                        <line x1={860} y1={60} x2={770} y2={100} stroke="url(#orbit-shoot-grad)" strokeWidth={2.4} strokeLinecap="round" />
                                    </g>

                                    <g className="orbit-ring-a">
                                        {[92, 212].map(r => (
                                            <ellipse key={r} cx={cx} cy={cy} rx={r * 1.28} ry={r * 0.82} fill="none" stroke="rgba(148,163,255,.18)" strokeDasharray="3 8" />
                                        ))}
                                    </g>
                                    <g className="orbit-ring-b">
                                        {[150, 272].map(r => (
                                            <ellipse key={r} cx={cx} cy={cy} rx={r * 1.28} ry={r * 0.82} fill="none" stroke="rgba(45,212,191,.14)" strokeDasharray="2 10" />
                                        ))}
                                    </g>

                                    {constellations.map((l, i) => (
                                        <line
                                            key={"const-" + i}
                                            className="orbit-constellation"
                                            x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y}
                                            stroke="rgba(255,209,102,.22)" strokeWidth={1} strokeDasharray="4 6"
                                            opacity={isDimmed(l.a) || isDimmed(l.b) ? 0.15 : 1}
                                        />
                                    ))}

                                    {visible.map(n => (
                                        <line
                                            key={"line-" + n.id}
                                            x1={cx} y1={cy} x2={n.x} y2={n.y}
                                            stroke={selected?.id === n.id ? "#ffd166" : n.kind === "server" ? "rgba(45,212,191,.32)" : "rgba(148,163,255,.28)"}
                                            strokeWidth={selected?.id === n.id ? 2.4 : 1}
                                            opacity={isDimmed(n) ? 0.18 : 1}
                                        />
                                    ))}

                                    {/* You */}
                                    <circle className="orbit-core-pulse" cx={cx} cy={cy} r={40} fill="none" stroke="#ffd166" strokeWidth={2} />
                                    <circle cx={cx} cy={cy} r={52} fill="url(#orbit-core)" opacity={0.95} />
                                    {me && avatarUrl(me) && (
                                        <>
                                            <clipPath id="orbit-clip-me"><circle cx={cx} cy={cy} r={28} /></clipPath>
                                            <image href={avatarUrl(me)!} x={cx - 28} y={cy - 28} width={56} height={56} clipPath="url(#orbit-clip-me)" />
                                        </>
                                    )}
                                    <circle cx={cx} cy={cy} r={28} fill="none" stroke="#ffd166" strokeWidth={2.5} />
                                    <text x={cx} y={cy + 50} textAnchor="middle" fill="#fff3cf" fontSize={14} fontWeight={700}
                                        style={{ paintOrder: "stroke", stroke: "#05071a", strokeWidth: 3 }}>
                                        {me?.globalName || me?.username || "You"}
                                    </text>

                                    {visible.map((n, i) => {
                                        const active = selected?.id === n.id || hoverId === n.id;
                                        const dim = isDimmed(n);
                                        return (
                                            <g
                                                key={n.id}
                                                className="orbit-node-in"
                                                style={{ cursor: "pointer", animationDelay: `${Math.min(i * 28, 700)}ms` }}
                                                onMouseEnter={() => setHoverId(n.id)}
                                                onMouseLeave={() => setHoverId(null)}
                                                onClick={() => { if (!drag.current?.moved) setSelectedId(n.id); }}
                                                onDoubleClick={(e: any) => { e.stopPropagation(); openNode(n); }}
                                            >
                                                <g className="orbit-float" style={{ opacity: dim ? 0.28 : 1, transition: "opacity .35s ease", animationDelay: `${(hashCode(n.id) * 5).toFixed(2)}s` }}>
                                                    <circle cx={n.x} cy={n.y} r={n.r + (active ? 11 : 6)}
                                                        fill={n.kind === "server" ? "rgba(45,212,191,.20)" : "rgba(88,101,242,.24)"} />
                                                    {n.image ? (
                                                        <image href={n.image} x={n.x - n.r} y={n.y - n.r} width={n.r * 2} height={n.r * 2}
                                                            clipPath={`url(#orbit-clip-${n.id})`} preserveAspectRatio="xMidYMid slice" />
                                                    ) : (
                                                        <>
                                                            <circle cx={n.x} cy={n.y} r={n.r} fill={n.kind === "server" ? "#0f766e" : "#4752c4"} />
                                                            <text x={n.x} y={n.y + 4} textAnchor="middle" fill="#fff" fontSize={Math.max(9, n.r * 0.62)} fontWeight={700}>
                                                                {initials(n.name)}
                                                            </text>
                                                        </>
                                                    )}
                                                    <circle cx={n.x} cy={n.y} r={n.r} fill="none"
                                                        stroke={active ? "#ffd166" : n.kind === "server" ? "#2dd4bf" : "#8b9bff"}
                                                        strokeWidth={active ? 2.8 : 1.4} />
                                                    {bursts.filter(b => b.nodeId === n.id).map(b => (
                                                        <circle key={b.key} className="orbit-supernova" cx={n.x} cy={n.y} r={n.r + 6}
                                                            fill="none" stroke="#ffd166" strokeWidth={3} />
                                                    ))}
                                                    {typingIds.has(n.id) && (
                                                        <circle className="orbit-typing-ring" cx={n.x} cy={n.y} r={n.r + 4}
                                                            fill="none" stroke="#8b9bff" strokeWidth={2} strokeDasharray="4 5" />
                                                    )}
                                                    {n.kind === "person" && (
                                                        <circle cx={n.x + n.r * 0.72} cy={n.y + n.r * 0.72} r={Math.max(4, n.r * 0.24)}
                                                            fill={statusColor(n.status)} stroke="#05071a" strokeWidth={2} />
                                                    )}
                                                    {n.streakDays >= 3 && (
                                                        <text x={n.x + n.r * 0.78} y={n.y - n.r * 0.72} fontSize={13}>🔥</text>
                                                    )}
                                                    {(active || n.r >= 23) && (
                                                        <text x={n.x} y={n.y + n.r + 16} textAnchor="middle" fill="#eef1ff" fontSize={12} fontWeight={600}
                                                            style={{ paintOrder: "stroke", stroke: "#05071a", strokeWidth: 3 }}>
                                                            {n.name.length > 22 ? n.name.slice(0, 21) + "…" : n.name}
                                                        </text>
                                                    )}
                                                </g>
                                            </g>
                                        );
                                    })}
                                </g>
                            </svg>

                            {hovered && (
                                <div style={{
                                    position: "absolute", left: `${(hovered.x / W) * 100}%`, top: `${(hovered.y / H) * 100}%`,
                                    transform: "translate(-50%, -130%)", pointerEvents: "none", zIndex: 3,
                                    background: "rgba(8,10,32,.92)", border: "1px solid rgba(255,209,102,.5)",
                                    borderRadius: 10, padding: "6px 10px", fontSize: 12, whiteSpace: "nowrap",
                                    boxShadow: "0 10px 30px rgba(0,0,0,.45)",
                                }}>
                                    <b>{hovered.name}</b>
                                    <span style={{ color: "#aab4e8" }}>
                                        {" "}· gravity {Math.round(hovered.score)} · {timeAgo(hovered.lastSeen)}
                                        {hovered.status ? ` · ${hovered.status}` : ""}
                                        {hovered.activity ? ` · ${hovered.activity}` : ""}
                                        {typingIds.has(hovered.id) ? " · typing…" : ""}
                                    </span>
                                </div>
                            )}

                            <div style={{ position: "absolute", left: 12, bottom: 10, fontSize: 11, color: "#aab4e8" }}>
                                Drag to pan · scroll to zoom · click a star · double-click to open · double-click space to reset
                            </div>
                        </div>

                        {/* Detail panel */}
                        <div style={{
                            borderRadius: 18, padding: 16, overflowY: "auto",
                            background: "linear-gradient(165deg, rgba(88,101,242,.14), rgba(10,14,43,.65))",
                            border: "1px solid rgba(148,163,255,.3)",
                            boxShadow: "0 18px 50px rgba(0,0,0,.3)",
                        }}>
                            {selected ? (
                                <>
                                    <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                                        {selected.image
                                            ? <img src={selected.image} alt="" style={{
                                                width: 58, height: 58, borderRadius: selected.kind === "server" ? 16 : "50%",
                                                border: "2px solid rgba(255,209,102,.75)", boxShadow: "0 0 22px rgba(255,209,102,.35)",
                                            }} />
                                            : <div style={{ width: 58, height: 58, borderRadius: "50%", background: "#4752c4", display: "grid", placeItems: "center", fontWeight: 800 }}>{initials(selected.name)}</div>}
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontSize: 18, fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{selected.name}</div>
                                            <div style={{ fontSize: 12, color: "#9aa3c7" }}>
                                                {selected.sub}{selected.isFriend ? " · friend" : ""}
                                                {selected.status ? ` · ${selected.status}` : ""}
                                                {selected.activity ? ` · ${selected.activity}` : ""}
                                                {selected.streakDays >= 2 ? ` · 🔥 ${selected.streakDays}-day streak` : ""}
                                            </div>
                                        </div>
                                    </div>

                                    {selectedCatchUp && (
                                        <div style={{
                                            marginTop: 14, borderRadius: 12, padding: "10px 12px", fontSize: 12, lineHeight: 1.55,
                                            background: "rgba(255,209,102,.10)", border: "1px solid rgba(255,209,102,.35)",
                                        }}>
                                            ✨ <b>Catch me up:</b> {selectedCatchUp.total} new since you last looked
                                            {selectedCatchUp.mentions ? ` · ${selectedCatchUp.mentions} mentions` : ""}
                                            {selectedCatchUp.questions ? ` · ${selectedCatchUp.questions} questions` : ""}
                                            {selectedCatchUp.links ? ` · ${selectedCatchUp.links} links` : ""}
                                            {selectedCatchUp.latest?.content ? <div style={{ color: "#c7cdf5", marginTop: 4 }}>Latest: “{selectedCatchUp.latest.content.slice(0, 110)}”</div> : null}
                                        </div>
                                    )}

                                    <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                                        <button className="orbit-chip" style={{ ...chip(false), flex: 1 }} onClick={() => flyTo(selected)}>
                                            🚀 Fly to
                                        </button>
                                        <button
                                            className="orbit-chip"
                                            style={{ ...chip(focusId === selected.id), flex: 1 }}
                                            onClick={() => {
                                                if (focusId === selected.id) {
                                                    setFocusId(null);
                                                    target.current = { x: 0, y: 0, k: 1 };
                                                    glide();
                                                } else {
                                                    setFocusId(selected.id);
                                                    flyTo(selected, 1.35);
                                                }
                                            }}
                                        >
                                            {focusId === selected.id ? "✕ Exit focus" : "◎ Focus mode"}
                                        </button>
                                    </div>

                                    <div style={{ marginTop: 14 }}>
                                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#9aa3c7" }}>
                                            <span>Gravity</span>
                                            <b style={{ color: "#ffd166" }}>
                                                {Math.round(selected.score)}
                                                {selected.trend > 2 ? ` · 🚀 +${selected.trend} this week` : selected.trend < -2 ? ` · cooling ${selected.trend}` : ""}
                                            </b>
                                        </div>
                                        <div style={{ height: 8, borderRadius: 999, background: "rgba(5,7,26,.6)", marginTop: 5, overflow: "hidden" }}>
                                            <div style={{
                                                height: "100%", borderRadius: 999,
                                                width: `${Math.max(4, (selected.score / maxScore) * 100)}%`,
                                                background: "linear-gradient(90deg,#5865f2,#8b5cf6,#ffd166)",
                                                transition: "width .5s cubic-bezier(.2,1,.3,1)",
                                            }} />
                                        </div>
                                    </div>

                                    <div style={{ marginTop: 12 }}>
                                        <div style={{ fontSize: 12, color: "#9aa3c7", marginBottom: 2 }}>Activity · last 14 days</div>
                                        {sparkline(selected.daily)}
                                    </div>

                                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 10, fontSize: 12 }}>
                                        {[
                                            ["Messages seen", selected.messages],
                                            ["Mentions of you", selected.mentions],
                                            ["Links shared", selected.links],
                                            ["Files shared", selected.files],
                                            ["Last seen", timeAgo(selected.lastSeen)],
                                            ["First seen", selected.firstSeen ? new Date(selected.firstSeen).toLocaleDateString() : "—"],
                                            ...(selected.affinity != null ? [["Affinity", Math.round(selected.affinity * 100) + "%"]] : []),
                                            ...(selected.friendSince ? [["Friends since", new Date(selected.friendSince).toLocaleDateString()]] : []),
                                        ].map(([label, value]) => (
                                            <div key={String(label)} style={{ background: "rgba(5,7,26,.45)", borderRadius: 10, padding: "8px 10px" }}>
                                                <div style={{ color: "#9aa3c7" }}>{label}</div>
                                                <div style={{ fontWeight: 700, marginTop: 2 }}>{value}</div>
                                            </div>
                                        ))}
                                    </div>

                                    {!!selected.mutualGuilds?.length && (
                                        <>
                                            <div style={{ marginTop: 14, fontWeight: 700, fontSize: 13 }}>Mutual servers</div>
                                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                                                {selected.mutualGuilds.map(g => <span key={g} style={chip(false)}>{g}</span>)}
                                            </div>
                                        </>
                                    )}

                                    {!!selected.topChannels?.length && (
                                        <>
                                            <div style={{ marginTop: 14, fontWeight: 700, fontSize: 13 }}>Where you cross paths</div>
                                            {selected.topChannels.map(c => (
                                                <div key={c.name} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "5px 0", color: "#c7cdf5" }}>
                                                    <span>{c.name}</span><b>{c.count}</b>
                                                </div>
                                            ))}
                                        </>
                                    )}

                                    {!!selected.recent.length && (
                                        <>
                                            <div style={{ marginTop: 14, fontWeight: 700, fontSize: 13 }}>Recent memories</div>
                                            {selected.recent.map(e => (
                                                <button
                                                    key={e.id}
                                                    className="orbit-card"
                                                    onClick={() => jumpTo(e)}
                                                    style={{
                                                        display: "block", width: "100%", textAlign: "left", cursor: "pointer",
                                                        borderRadius: 10, padding: "7px 9px", marginTop: 6, color: "inherit",
                                                        background: "rgba(88,101,242,.09)", border: "1px solid rgba(148,163,255,.2)",
                                                        fontSize: 12, lineHeight: 1.4,
                                                    }}
                                                >
                                                    <span style={{ color: "#9aa3c7" }}>{timeAgo(e.ts)} · </span>
                                                    {e.content ? (e.content.length > 90 ? e.content.slice(0, 89) + "…" : e.content) : "(attachment)"}
                                                </button>
                                            ))}
                                        </>
                                    )}

                                    <button
                                        onClick={() => openNode(selected)}
                                        style={{
                                            marginTop: 16, width: "100%", padding: "11px 12px", borderRadius: 11, border: "none",
                                            background: "linear-gradient(135deg,#5865f2,#8b5cf6)", color: "#fff", fontWeight: 800, cursor: "pointer",
                                            boxShadow: "0 10px 26px rgba(88,101,242,.4)",
                                        }}
                                    >
                                        {selected.kind === "server" ? "Open server" : "Open DM"}
                                    </button>
                                    <div style={{ marginTop: 10, fontSize: 11, color: "#8b93b8", lineHeight: 1.5 }}>
                                        Orbit only remembers messages this client received while open.
                                        Deleted messages are removed from memory. Wipe anytime in Memory.
                                    </div>
                                </>
                            ) : (
                                <div style={{ color: "#c7cdf5", lineHeight: 1.6 }}>
                                    Your universe is still forming. Chat a little with Orbit enabled —
                                    friends and affinity seed the map instantly, and every message your
                                    client sees makes the right stars brighter.
                                </div>
                            )}
                        </div>
                    </div>
                ) : (
                    <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, paddingRight: 4 }}>
                        {results.length === 0 && (
                            <div style={{ color: "#9aa3c7", padding: 18, lineHeight: 1.6 }}>
                                No memories match yet. Orbit remembers messages your client receives while it’s open —
                                give it a little time in your servers and DMs, then try
                                {" "}<b>link</b>, <b>has:file</b>, or a person’s name.
                            </div>
                        )}
                        {results.map(e => (
                            <button
                                key={e.id}
                                className="orbit-card"
                                onClick={() => jumpTo(e)}
                                style={{
                                    textAlign: "left", cursor: "pointer", borderRadius: 12, padding: "10px 12px",
                                    background: "rgba(88,101,242,.08)", border: "1px solid rgba(148,163,255,.22)", color: "inherit",
                                }}
                            >
                                <div style={{ fontSize: 12, color: "#9aa3c7", marginBottom: 4 }}>
                                    <b style={{ color: "#eef1ff" }}>{e.authorName}</b>
                                    {" · "}{e.guildName ? `#${e.channelName} · ${e.guildName}` : e.channelName}
                                    {" · "}{timeAgo(e.ts)}
                                    {e.hasLink ? " · 🔗" : ""}{e.hasFile ? " · 📎" : ""}{e.mentionsMe ? " · @you" : ""}
                                </div>
                                <div style={{ fontSize: 13, lineHeight: 1.45, wordBreak: "break-word" }}>
                                    {e.content || (e.hasFile ? "(attachment)" : "(no text)")}
                                </div>
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </Modal>
    );
}, { noop: false });


function openOrbit() {
    loadMemory().then(() => openModal(props => <OrbitModal modalProps={props} />));
}

const OrbitButton: ChatBarButtonFactory = ({ isMainChat }) => {
    if (!isMainChat) return null;
    return (
        <ChatBarButton tooltip="Orbit — your Discord universe" onClick={openOrbit}>
            <OrbitIcon />
        </ChatBarButton>
    );
};

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

export default definePlugin({
    name: "Orbit",
    description: "Your Discord universe, mapped: people & servers as a star map by how much you interact, plus a private local memory to find that link/file/promise without exact words.",
    tags: ["Friends", "Servers", "Utility", "Fun"],
    authors: [{ name: "el", id: 0n }],
    settings,

    chatBarButton: {
        icon: OrbitIcon,
        render: OrbitButton,
    },

    commands: [
        {
            name: "orbit",
            description: "Open Orbit — your Discord universe, mapped",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: () => openOrbit(),
        },
    ],

    flux: {
        TYPING_START({ userId, channelId }: any) {
            try {
                const me = UserStore.getCurrentUser();
                if (!userId || userId === me?.id) return;
                const channel = ChannelStore.getChannel(channelId) as any;
                emitLive({ type: "typing", userId, guildId: channel?.guild_id ?? null });
            } catch { /* noop */ }
        },
        MESSAGE_CREATE({ message, optimistic }: any) {
            if (!optimistic) recordMessage(message);
        },
        MESSAGE_UPDATE({ message }: any) {
            if (!message?.id) return;
            const i = memory.findIndex(e => e.id === message.id);
            if (i >= 0 && typeof message.content === "string") {
                memory[i] = {
                    ...memory[i],
                    content: message.content.slice(0, 500),
                    hasLink: LINK_RE.test(message.content),
                    isQuestion: message.content.includes("?"),
                    isPromise: PROMISE_RE.test(message.content),
                    hasDate: DATE_RE.test(message.content),
                };
                scheduleSave();
            }
        },
        MESSAGE_DELETE({ id }: any) {
            const before = memory.length;
            memory = memory.filter(e => e.id !== id);
            if (memory.length !== before) scheduleSave();
        },
    },

    start() {
        loadMemory();
    },

    stop() {
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
            DataStore.set(STORE_KEY, memory).catch(() => { });
        }
    },
});
