// ============================================================
// RIVION — main.js  (v3.0)
// Muallif: Sarvarbek Rahmonjonov
// v3.0: xatolar tuzatildi, chat qayta yozildi (rasm, emoji, o'qildi,
//       typing, online status), barcha "tez kunda" tugmalar ishlaydi.
// ============================================================
import { auth, db, supabase, onAuthStateChanged } from './firebase-config.js';
import {
    collection, addDoc, setDoc, getDoc, doc, deleteDoc,
    query, where, limit, orderBy, onSnapshot, getDocs,
    serverTimestamp, updateDoc, arrayUnion, arrayRemove,
    increment, writeBatch
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { updateProfile, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

window.db = db; window.auth = auth; window.supabase = supabase;

// ============================================================
// YORDAMCHILAR
// ============================================================
const $ = (id) => document.getElementById(id);
const ONLINE_MS = 3 * 60 * 1000;

function escapeHTML(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
const esc = escapeHTML;

// Faqat xavfsiz URL (http/https/data:image/blob) — aks holda bo'sh
function safeUrl(u) {
    if (typeof u !== 'string') return '';
    const s = u.trim();
    return /^(https?:\/\/|data:image\/|data:video\/|blob:)/i.test(s) ? s : '';
}

// Oflayn ishlaydigan avatar (ism bosh harfi bilan)
function fallbackAvatar(name) {
    const n = (name && String(name).trim()) || '?';
    const ch = esc(n[0].toUpperCase());
    let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${h},35%,55%)"/><text x="50" y="66" font-size="48" font-family="Arial" font-weight="bold" fill="#fff" text-anchor="middle">${ch}</text></svg>`;
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
const avatarOf = (url, name) => safeUrl(url) || fallbackAvatar(name);

// Rasm xatosi: bitta marta fallback (cheksiz loop yo'q)
document.addEventListener('error', (e) => {
    const t = e.target;
    if (!t || t.tagName !== 'IMG' || t.dataset.fb === '1') return;
    t.dataset.fb = '1';
    t.src = fallbackAvatar(t.dataset.name || t.alt || 'U');
}, true);

function setSafeImage(img, url, name) {
    if (!img) return;
    img.dataset.fb = '';
    img.dataset.name = name || 'U';
    img.src = avatarOf(url, name);
}

function toMs(ts) {
    if (!ts) return 0;
    if (typeof ts === 'number') return ts;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (ts.seconds) return ts.seconds * 1000;
    if (ts instanceof Date) return ts.getTime();
    return 0;
}
function formatClock(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function formatTimeAgo(ms) {
    if (!ms) return 'hozirgina';
    const s = Math.floor((Date.now() - ms) / 1000);
    if (s < 45) return 'hozirgina';
    const m = Math.floor(s / 60); if (m < 60) return `${Math.max(m, 1)} daqiqa oldin`;
    const h = Math.floor(m / 60); if (h < 24) return `${h} soat oldin`;
    const d = Math.floor(h / 24); if (d < 7) return `${d} kun oldin`;
    return new Date(ms).toLocaleDateString('uz-UZ');
}
function dayLabel(ms) {
    const d = new Date(ms), t = new Date();
    const same = (a, b) => a.toDateString() === b.toDateString();
    if (same(d, t)) return 'Bugun';
    const y = new Date(t); y.setDate(t.getDate() - 1);
    if (same(d, y)) return 'Kecha';
    return d.toLocaleDateString('uz-UZ', { day: 'numeric', month: 'long', year: 'numeric' });
}
function calculateAge(s) {
    if (!s) return '';
    const t = new Date(), b = new Date(s);
    if (isNaN(b)) return '';
    let a = t.getFullYear() - b.getFullYear();
    const m = t.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && t.getDate() < b.getDate())) a--;
    return a;
}
const getChatId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// Matnni xavfsiz HTML ga: #hashtag va havolalar
function richText(str) {
    let s = esc(str);
    s = s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/(^|[\s(])#([\p{L}\p{N}_]{2,40})/gu, '$1<a class="hashtag" data-act="tag" data-tag="$2">#$2</a>');
    s = s.replace(/(^|[\s(])@([a-zA-Z0-9_.]{3,20})/g, '$1<a class="mention" data-act="mention" data-username="$2">@$2</a>');
    return s.replace(/\n/g, '<br>');
}
const extractTags = (t) => [...new Set([...(t || '').matchAll(/(?:^|\s)#([\p{L}\p{N}_]{2,40})/gu)].map(m => m[1].toLowerCase()))].slice(0, 10);

// ---------- Rasmni siqish (Firestore 1MB limiti uchun) ----------
function compressImage(file, maxSide = 1080, quality = 0.82, maxChars = 700000) {
    return new Promise((res, rej) => {
        if (!file || !file.type.startsWith('image/')) return rej(new Error('Faqat rasm fayli tanlang'));
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
            let w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
            const c = document.createElement('canvas');
            let q = quality, out = '';
            for (let i = 0; i < 6; i++) {
                c.width = w; c.height = h;
                const x = c.getContext('2d');
                x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
                out = c.toDataURL('image/jpeg', q);
                if (out.length <= maxChars) break;
                q = Math.max(0.5, q - 0.1); w = Math.round(w * 0.85); h = Math.round(h * 0.85);
            }
            out.length <= maxChars ? res(out) : rej(new Error('Rasm juda katta'));
        };
        img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Rasmni o'qib bo'lmadi")); };
        img.src = url;
    });
}

// ---------- Video yuklash (Supabase 'videos' bucket) ----------
async function uploadVideo(file, onStep) {
    if (!file || !file.type.startsWith('video/')) throw new Error('Faqat video fayl tanlang');
    if (file.size > 100 * 1024 * 1024) throw new Error("Video 100MB dan oshmasligi kerak");
    const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    onStep?.('Yuklanmoqda...', 30);
    const { error } = await supabase.storage.from('videos').upload(name, file, { cacheControl: '3600', upsert: false, contentType: file.type });
    if (error) throw error;
    onStep?.('Havola olinmoqda...', 80);
    return { url: supabase.storage.from('videos').getPublicUrl(name).data.publicUrl, path: name };
}
function supabasePathFromUrl(url) {
    const m = /\/object\/public\/videos\/(.+)$/.exec(url || '');
    return m ? decodeURIComponent(m[1]) : null;
}

// ---------- Toast ----------
function showToast(message, type = 'info') {
    const box = $('toastContainer');
    if (!box) return;
    const text = String(message);
    if ([...box.querySelectorAll('.toast span')].some(s => s.textContent === text)) return;
    while (box.querySelectorAll('.toast').length >= 4) box.querySelector('.toast').remove();
    const icons = { success: 'fa-check-circle', error: 'fa-times-circle', info: 'fa-info-circle', warning: 'fa-exclamation-circle' };
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.innerHTML = `<i class="fas ${icons[type] || icons.info} toast-icon"></i><span></span><button class="toast-close" aria-label="Yopish">×</button>`;
    t.querySelector('span').textContent = text;
    t.querySelector('button').onclick = () => t.remove();
    box.appendChild(t);
    setTimeout(() => { t.classList.add('removing'); setTimeout(() => t.remove(), 300); }, 3500);
}
window.showToast = showToast;

// ---------- Listener boshqaruvi ----------
const L = {
    m: new Map(),
    set(k, fn) { try { this.m.get(k)?.(); } catch { } this.m.set(k, fn); },
    off(k) { try { this.m.get(k)?.(); } catch { } this.m.delete(k); },
    clear() { this.m.forEach(f => { try { f(); } catch { } }); this.m.clear(); }
};
// Indeks yo'q bo'lsa (failed-precondition) orderBy'siz zaxira so'rov ishlatiladi
function listen(key, q, fallbackQ, cb) {
    const start = (qq, isFb) => onSnapshot(qq, s => cb(s.docs, null), err => {
        console.warn(`[${key}] listener xatosi:`, err.code || err.message);
        if (!isFb && fallbackQ) L.set(key, start(fallbackQ, true));
        else cb([], err);
    });
    L.set(key, start(q, false));
}

// ---------- Global holat ----------
let me = null, meData = null;
let following = new Set();
const userCache = new Map();
async function getUser(uid, force = false) {
    if (!uid) return null;
    const c = userCache.get(uid);
    if (c && !force && Date.now() - c.t < 60000) return c.data;
    try {
        const s = await getDoc(doc(db, 'users', uid));
        const data = s.exists() ? { id: uid, ...s.data() } : null;
        userCache.set(uid, { data, t: Date.now() });
        return data;
    } catch { return c?.data || null; }
}
const isOnline = (u) => !!u && Date.now() - toMs(u.lastSeen) < ONLINE_MS;
const myName = () => meData?.displayName || me?.displayName || 'Foydalanuvchi';
const myPhoto = () => meData?.photoURL || me?.photoURL || '';

// ---------- Delegatsiya (inline onclick o'rniga xavfsiz data-act) ----------
const ACT = {};
document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const fn = ACT[el.dataset.act];
    if (fn) { e.preventDefault?.(); fn(el, e); }
});

// ============================================================
// NAVIGATSIYA
// ============================================================
let currentSection = 'home';
const sectionLoaders = {
    chat: () => renderInbox(),
    notifications: () => loadNotifications(),
    explore: () => loadExplore(),
    reels: () => window.loadReels(),
    meetings: () => loadCommunity(),
    profile: () => renderProfileSection(),
    bookmarks: () => loadBookmarks(),
};
window.showSection = function (id) {
    if (!$(`${id}-section`)) id = 'home';
    if (currentSection === 'reels' && id !== 'reels') document.querySelectorAll('#reels-grid video').forEach(v => v.pause());
    currentSection = id;
    document.body.dataset.section = id;
    document.querySelectorAll('.content-section').forEach(s => s.classList.toggle('active', s.id === `${id}-section`));
    document.querySelectorAll('.side-menu li, .m-nav-item').forEach(i => {
        if (i.dataset.section) i.classList.toggle('active', i.dataset.section === id);
    });
    if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
    window.scrollTo(0, 0);
    if (me) sectionLoaders[id]?.();
};
document.querySelectorAll('.side-menu li[data-section], .m-nav-item[data-section]').forEach(item => {
    item.addEventListener('click', () => { window.showSection(item.dataset.section); closeDrawer(); });
    item.addEventListener('keydown', (e) => { if (e.key === 'Enter') item.click(); });
});

// Drawer
const sideDrawerEl = $('sideDrawer'), drawerOverlay = $('drawerOverlay'), burgerBtn = $('burgerBtn');
function openDrawer() { sideDrawerEl?.classList.add('open'); drawerOverlay?.classList.add('visible'); burgerBtn?.setAttribute('aria-expanded', 'true'); }
function closeDrawer() { sideDrawerEl?.classList.remove('open'); drawerOverlay?.classList.remove('visible'); burgerBtn?.setAttribute('aria-expanded', 'false'); }
window.closeDrawer = closeDrawer;
burgerBtn?.addEventListener('click', openDrawer);
$('closeDrawer')?.addEventListener('click', closeDrawer);
$('navUserMenu')?.addEventListener('click', openDrawer);
drawerOverlay?.addEventListener('click', closeDrawer);

// Tema (standart: yorqin — eski Facebook uslubi)
function applyTheme(theme) {
    const light = theme !== 'dark';
    document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
    document.body.classList.toggle('dark-mode', !light);
    document.body.classList.toggle('light-mode', light);
    const icon = $('themeIcon'), label = $('themeLabel');
    if (icon) icon.className = light ? 'fas fa-sun' : 'fas fa-moon';
    if (label) label.textContent = light ? 'Rejim: Yorqin' : 'Rejim: Qora';
}
$('themeToggle')?.addEventListener('click', () => {
    const next = document.body.classList.contains('light-mode') ? 'dark' : 'light';
    applyTheme(next);
    try { localStorage.setItem('rivion_theme', next); } catch { }
});
applyTheme((() => { try { return localStorage.getItem('rivion_theme'); } catch { return null; } })() || 'light');

// Global qidiruv
$('globalSearchInput')?.addEventListener('input', debounce((e) => {
    const v = e.target.value.trim();
    if (v.length < 2) return;
    window.showSection('explore');
    const ex = $('exploreSearch');
    if (ex) { ex.value = v; window.searchExplore(v); }
}, 400));
document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('globalSearchInput')?.focus(); }
    if (e.key === 'Escape') {
        document.querySelector('.lightbox')?.remove();
        closeAllModals();
    }
});
function closeAllModals() {
    window.closeVideoViewer?.(); window.closeAddReelModal?.(); window.closeMyProfileModal?.();
    window.closeProfileModal?.(); window.closeInfo?.(); window.closeInterests?.(); window.closeAddStory?.();
    window.closeStoryViewer?.(); window.closeDiscoveryModal?.(); window.closeQuickCreate?.();
    window.closePostModal?.(); window.closeReelComments?.(); closeDrawer();
    ['connection-modal', 'create-group-modal', 'create-event-modal'].forEach(id => { const m = $(id); if (m) m.style.display = 'none'; });
}
// Overlay (fon) bosilganda yopish — tozalash funksiyalari bilan
document.addEventListener('mousedown', (e) => {
    const t = e.target;
    if (!t.classList?.contains('modal-overlay')) return;
    if (t.id === 'video-viewer-modal') window.closeVideoViewer();
    else if (t.id === 'story-viewer-modal') window.closeStoryViewer();
    else if (t.id === 'add-reel-modal') window.closeAddReelModal();
    else t.style.display = 'none';
    document.body.style.overflow = '';
});

// ============================================================
// AUTH + PRESENCE
// ============================================================
let presenceTimer = null;
function touchPresence() {
    if (!me || document.hidden) return;
    updateDoc(doc(db, 'users', me.uid), { lastSeen: serverTimestamp() }).catch(() => { });
}
function startPresence() {
    stopPresence();
    touchPresence();
    presenceTimer = setInterval(touchPresence, 60000);
}
function stopPresence() { clearInterval(presenceTimer); presenceTimer = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden) { touchPresence(); markChatRead(); } });

let currentFeed = 'forYou';
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        me = null; meData = null; L.clear(); stopPresence();
        if (/main\.html$|\/$/.test(location.pathname) || location.pathname.endsWith('main')) location.href = 'index.html';
        return;
    }
    if (me?.uid === user.uid) return;
    me = user;
    try {
        const ref = doc(db, 'users', user.uid);
        let snap = await getDoc(ref), isNew = false;
        if (!snap.exists()) {
            isNew = true;
            await setDoc(ref, {
                uid: user.uid,
                displayName: user.displayName || user.email?.split('@')[0] || 'Yangi foydalanuvchi',
                photoURL: user.photoURL || '', email: user.email || '',
                createdAt: serverTimestamp(), lastSeen: serverTimestamp(),
                username: '', age: '', city: '', study: '', bio: '', goals: '', interests: '', travel: '',
                gender: 'male', followers: [], following: []
            });
            snap = await getDoc(ref);
        }
        meData = { id: user.uid, ...snap.data() };
        following = new Set(meData.following || []);
        applyMyUI();

        // O'z hujjatimizni real-time kuzatish (obunalar, rasm va h.k. doim yangi)
        let lastFollowKey = [...following].sort().join(',');
        L.set('self', onSnapshot(ref, (s) => {
            if (!s.exists()) return;
            meData = { id: user.uid, ...s.data() };
            userCache.set(user.uid, { data: meData, t: Date.now() });
            following = new Set(meData.following || []);
            applyMyUI();
            syncFollowButtons();
            const key = [...following].sort().join(',');
            if (key !== lastFollowKey) { lastFollowKey = key; if (currentFeed === 'following') loadPosts('following'); loadWidgets(); }
            if (currentSection === 'profile') renderProfileSection();
        }));

        startPresence();
        setupBadges();
        listenChats();
        listenBookmarks();
        loadPosts(currentFeed);
        loadStories();
        loadTrending();
        loadWidgets();
        const hash = location.hash.replace('#', '');
        window.showSection($(`${hash}-section`) ? hash : 'home');
        const qs = new URLSearchParams(location.search);
        if (qs.get('u')) window.viewUserProfile(qs.get('u'));
        if (isNew) { window.showSection('profile'); window.openMyProfileModal(); }
    } catch (err) {
        console.error('Profil yuklashda xato:', err);
        showToast("Profilni yuklab bo'lmadi. Internetni tekshiring.", 'error');
    }
});

function applyMyUI() {
    const name = myName(), photo = myPhoto();
    ['userAvatar', 'drawerAvatar', 'inputAvatar', 'storyMyAvatar', 'mobileProfileAvatar', 'user-profile-img'].forEach(id => {
        const el = $(id);
        if (el && el.dataset.src !== photo) { setSafeImage(el, photo, name); el.dataset.src = photo; }
    });
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('userNameDisplay', name.split(' ')[0]);
    set('drawerName', name);
    set('drawerHandle', meData?.username ? `@${meData.username}` : '@username');
}

// ============================================================
// BILDIRISHNOMALAR
// ============================================================
// like/follow/interest uchun deterministik ID — takroriy bildirishnoma yaratilmaydi
async function sendNotification(toUid, type, text = '', extra = {}) {
    if (!me || !toUid || toUid === 'undefined' || toUid === me.uid) return;
    const payload = {
        toUid, fromUid: me.uid, fromName: myName(), fromPhoto: myPhoto(),
        type, postText: String(text || '').slice(0, 120), postId: extra.postId || null,
        isRead: false, createdAt: serverTimestamp()
    };
    try {
        if (['like', 'follow', 'interest'].includes(type)) {
            await setDoc(doc(db, 'notifications', `${type}_${me.uid}_${extra.postId || toUid}`), payload);
        } else await addDoc(collection(db, 'notifications'), payload);
    } catch (e) { /* dublikat yoki ruxsat yo'q — jim */ }
}
window.sendNotification = sendNotification;

async function notifyMentions(text, postId) {
    const names = [...new Set([...(text || '').matchAll(/(?:^|\s)@([a-zA-Z0-9_.]{3,20})/g)].map(m => m[1].toLowerCase()))].slice(0, 3);
    for (const n of names) {
        try {
            const s = await getDocs(query(collection(db, 'users'), where('username', '==', n), limit(1)));
            if (!s.empty) sendNotification(s.docs[0].id, 'mention', text, { postId });
        } catch { }
    }
}

function setupBadges() {
    const q = query(collection(db, 'notifications'), where('toUid', '==', me.uid), where('isRead', '==', false));
    L.set('unreadBadge', onSnapshot(q, snap => {
        const n = snap.size, show = n > 0;
        const dot = $('navNotifDot'), side = $('sidebarNotifBadge');
        if (dot) { dot.style.display = show ? 'block' : 'none'; dot.textContent = show ? (n > 9 ? '9+' : n) : ''; }
        if (side) { side.textContent = show ? n : ''; side.style.display = show ? 'inline-block' : 'none'; }
        if (show && currentSection === 'notifications') markNotifsRead();
    }, () => { }));
}

let notifFilter = 'all';
const NOTIF_TEXT = {
    like: 'postingizni yoqtirdi', comment: 'postingizga izoh qoldirdi', follow: 'sizga obuna bo\'ldi',
    interest: 'sizga qiziqish bildirdi', mention: 'sizni eslatib o\'tdi', story: 'story ga javob berdi'
};
const NOTIF_GROUP = { all: null, likes: ['like'], comments: ['comment'], follows: ['follow', 'interest'], mentions: ['mention'] };
let notifDocs = [];
function loadNotifications() {
    if (!me) return;
    const col = collection(db, 'notifications');
    listen('notifications',
        query(col, where('toUid', '==', me.uid), orderBy('createdAt', 'desc'), limit(50)),
        query(col, where('toUid', '==', me.uid), limit(50)),
        (docs) => {
            notifDocs = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
            renderNotifications();
        });
    markNotifsRead();
}
function renderNotifications() {
    const list = $('notifications-list');
    if (!list) return;
    const types = NOTIF_GROUP[notifFilter];
    const items = notifDocs.filter(n => !types || types.includes(n.type));
    if (!items.length) {
        list.innerHTML = `<div class="empty-state"><div class="empty-icon"><i class="fas fa-bell-slash"></i></div><p>Bildirishnomalar yo'q</p></div>`;
        return;
    }
    list.innerHTML = items.map(n => `
        <div class="notif-item ${n.isRead ? '' : 'unread'}" data-act="notif" data-uid="${esc(n.fromUid)}" data-post="${esc(n.postId || '')}">
            <div class="notif-avatar"><img src="${esc(avatarOf(n.fromPhoto, n.fromName))}" data-name="${esc(n.fromName)}" alt=""></div>
            <div class="notif-text"><strong>${esc(n.fromName || 'Kimdir')}</strong> ${NOTIF_TEXT[n.type] || 'bildirishnoma'}
                ${n.postText ? `<br><small>"${esc(n.postText.slice(0, 80))}"</small>` : ''}</div>
            <span class="notif-time">${formatTimeAgo(toMs(n.createdAt))}</span>
        </div>`).join('');
}
ACT.notif = (el) => { el.dataset.post ? window.openPostModal(el.dataset.post) : window.viewUserProfile(el.dataset.uid); };
document.querySelectorAll('.notif-tab').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.notif-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    notifFilter = tab.dataset.notif || 'all';
    renderNotifications();
}));
async function markNotifsRead() {
    if (!me) return;
    try {
        const snap = await getDocs(query(collection(db, 'notifications'), where('toUid', '==', me.uid), where('isRead', '==', false)));
        if (snap.empty) return;
        const batch = writeBatch(db);
        snap.docs.slice(0, 450).forEach(d => batch.update(d.ref, { isRead: true }));
        await batch.commit();
    } catch (e) { console.warn('markNotifsRead', e.code || e.message); }
}
window.markAllNotifRead = async () => { await markNotifsRead(); showToast("Barchasi o'qildi deb belgilandi", 'success'); };

// ============================================================
// POST YARATISH
// ============================================================
const postText = $('postText'), postBtn = $('postBtn'), imageInput = $('imageInput');
let pendingMedia = null;   // {kind:'image', dataURL} | {kind:'video', file, objUrl}
let postFeeling = '', postLocation = '';
let isPosting = false;

function pollOptions() { return ['pollOpt1', 'pollOpt2', 'pollOpt3'].map(id => ($(id)?.value || '').trim()).filter(Boolean); }
function refreshPostBtn() {
    if (!postBtn) return;
    const has = (postText?.value.trim().length > 0) || pendingMedia || pollOptions().length >= 2;
    postBtn.disabled = !has || isPosting;
}
postText?.addEventListener('input', function () {
    this.style.height = 'auto'; this.style.height = `${Math.min(this.scrollHeight, 300)}px`; refreshPostBtn();
});
['pollOpt1', 'pollOpt2', 'pollOpt3'].forEach(id => $(id)?.addEventListener('input', refreshPostBtn));

imageInput?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        if (file.type.startsWith('video/')) {
            if (file.size > 100 * 1024 * 1024) throw new Error('Video 100MB dan oshmasligi kerak');
            clearPendingMedia(false);
            pendingMedia = { kind: 'video', file, objUrl: URL.createObjectURL(file) };
        } else {
            const dataURL = await compressImage(file, 1080, 0.82);
            clearPendingMedia(false);
            pendingMedia = { kind: 'image', dataURL };
        }
        showMediaPreview();
    } catch (err) { showToast(err.message, 'error'); imageInput.value = ''; }
    refreshPostBtn();
});
function showMediaPreview() {
    const area = $('mediaPreviewArea'), img = $('mediaPreviewImg');
    let vid = $('mediaPreviewVid');
    if (!vid && area) { vid = document.createElement('video'); vid.id = 'mediaPreviewVid'; vid.controls = true; vid.muted = true; vid.style.display = 'none'; area.insertBefore(vid, area.firstChild); }
    if (!pendingMedia) return;
    if (pendingMedia.kind === 'image') { img.src = pendingMedia.dataURL; img.style.display = 'block'; if (vid) vid.style.display = 'none'; }
    else { vid.src = pendingMedia.objUrl; vid.style.display = 'block'; img.style.display = 'none'; }
    area.style.display = 'block';
}
function clearPendingMedia(resetInput = true) {
    if (pendingMedia?.objUrl) URL.revokeObjectURL(pendingMedia.objUrl);
    pendingMedia = null;
    const area = $('mediaPreviewArea'), img = $('mediaPreviewImg'), vid = $('mediaPreviewVid');
    if (img) { img.src = ''; img.style.display = 'none'; }
    if (vid) { vid.removeAttribute('src'); vid.style.display = 'none'; }
    if (area) area.style.display = 'none';
    if (resetInput && imageInput) imageInput.value = '';
}
window.removePostMedia = () => { clearPendingMedia(); refreshPostBtn(); };

function renderContextTags() {
    const row = $('postContextRow'), f = $('postFeelingTag'), l = $('postLocationTag');
    if (f) { f.textContent = postFeeling ? `${postFeeling} ✕` : ''; f.style.display = postFeeling ? 'inline-block' : 'none'; f.dataset.act = 'clearFeeling'; }
    if (l) { l.textContent = postLocation ? `📍 ${postLocation} ✕` : ''; l.style.display = postLocation ? 'inline-block' : 'none'; l.dataset.act = 'clearLocation'; }
    if (row) row.style.display = (postFeeling || postLocation) ? 'flex' : 'none';
}
ACT.clearFeeling = () => { postFeeling = ''; renderContextTags(); };
ACT.clearLocation = () => { postLocation = ''; renderContextTags(); };
window.openEmojiPicker = () => { const p = $('emojiPickerPopup'); if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none'; };
window.selectFeeling = (f) => { postFeeling = f; renderContextTags(); const p = $('emojiPickerPopup'); if (p) p.style.display = 'none'; };
window.openLocationPicker = () => {
    const v = prompt('Joylashuvingizni kiriting:', postLocation);
    if (v === null) return;
    postLocation = v.trim().slice(0, 60); renderContextTags();
};
window.openPollCreator = () => { const p = $('pollCreator'); if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none'; };
window.closePollCreator = () => {
    const p = $('pollCreator'); if (p) p.style.display = 'none';
    ['pollOpt1', 'pollOpt2', 'pollOpt3'].forEach(id => { if ($(id)) $(id).value = ''; }); refreshPostBtn();
};

postBtn?.addEventListener('click', async () => {
    if (isPosting || !me) return;
    const text = postText.value.trim();
    const opts = pollOptions();
    if (!text && !pendingMedia && opts.length < 2) return;
    if ($('pollCreator')?.style.display === 'block' && opts.length === 1) return showToast("So'rovnomada kamida 2 ta variant bo'lishi kerak", 'error');
    isPosting = true; postBtn.disabled = true; postBtn.textContent = 'Yuborilmoqda...';
    try {
        let mediaURL = null, videoURL = null;
        if (pendingMedia?.kind === 'image') mediaURL = pendingMedia.dataURL;
        if (pendingMedia?.kind === 'video') videoURL = (await uploadVideo(pendingMedia.file)).url;
        const data = {
            authorName: myName(), authorPhoto: myPhoto(), uid: me.uid,
            content: text, mediaURL, videoURL, tags: extractTags(text),
            privacy: $('postPrivacy')?.value || 'public',
            feeling: postFeeling || null, location: postLocation || null,
            likes: [], commentsCount: 0, createdAt: serverTimestamp()
        };
        const days = parseInt($('pollDuration')?.value || '3', 10);
        if (opts.length >= 2) { data.poll = { options: opts, endsAt: Date.now() + days * 86400000 }; data.pollVotes = {}; }
        const ref = await addDoc(collection(db, 'posts'), data);
        notifyMentions(text, ref.id);
        postText.value = ''; postText.style.height = 'auto';
        clearPendingMedia(); postFeeling = ''; postLocation = ''; renderContextTags(); window.closePollCreator();
        showToast('Post ulashildi', 'success');
    } catch (err) {
        console.error('Post xatosi:', err);
        showToast(err.message?.includes('longer than') ? 'Post hajmi juda katta' : 'Post yuborilmadi: ' + (err.message || 'xatolik'), 'error');
    } finally {
        isPosting = false; postBtn.textContent = 'Ulashish'; refreshPostBtn();
    }
});

// ============================================================
// LENTA
// ============================================================
document.querySelectorAll('.feed-tab[data-feed]').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.feed-tab[data-feed]').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    currentFeed = tab.dataset.feed;
    loadPosts(currentFeed);
}));

let feedDocs = [];
const canSee = (d) => {
    const a = d.uid || d.authorId;
    if (a === me?.uid) return true;
    if (d.privacy === 'private') return false;
    if (d.privacy === 'friends') return following.has(a);
    return true;
};
function loadPosts(feedType = 'forYou') {
    const list = $('postsList');
    if (!list || !me) return;
    currentFeed = feedType;
    list.innerHTML = `<div class="empty-state"><div class="loading-spinner"></div></div>`;
    const col = collection(db, 'posts');
    listen('posts', query(col, orderBy('createdAt', 'desc'), limit(feedType === 'forYou' ? 40 : 100)), null, (docs, err) => {
        if (err) { list.innerHTML = `<div class="empty-state"><div class="empty-icon"><i class="fas fa-exclamation-circle"></i></div><p>Yuklab bo'lmadi</p></div>`; return; }
        feedDocs = docs.map(d => ({ id: d.id, ...d.data() }));
        renderFeed();
    });
}
function renderFeed() {
    const list = $('postsList');
    if (!list) return;
    let items = feedDocs.filter(canSee);
    if (currentFeed === 'following') items = items.filter(p => following.has(p.uid) || p.uid === me.uid);
    if (currentFeed === 'trending') {
        const week = Date.now() - 7 * 86400000;
        items = items.filter(p => toMs(p.createdAt) > week || !p.createdAt)
            .sort((a, b) => ((b.likes?.length || 0) + (b.commentsCount || 0) * 2) - ((a.likes?.length || 0) + (a.commentsCount || 0) * 2));
    }
    // Ochiq izoh qutilari va yozilayotgan matnni saqlab qolish
    const drafts = {};
    list.querySelectorAll('.comment-input').forEach(i => { if (i.value) drafts[i.id] = i.value; });
    const focusId = document.activeElement?.classList?.contains('comment-input') ? document.activeElement.id : null;
    if (!items.length) {
        list.innerHTML = `<div class="empty-state"><div class="empty-icon"><i class="fas fa-wind"></i></div><p>${currentFeed === 'following' ? "Obuna bo'lgan odamlaringiz hali post yozmagan" : "Hali postlar yo'q"}</p></div>`;
        return;
    }
    list.innerHTML = items.map(p => postHTML(p.id, p)).join('');
    openBoxes.forEach(id => { const b = $(`comment-box-${id}`); if (b) { b.style.display = 'block'; renderComments(id); } else openBoxes.delete(id); });
    Object.entries(drafts).forEach(([id, v]) => { if ($(id)) $(id).value = v; });
    if (focusId && $(focusId)) $(focusId).focus();
    hydrateAuthors(list);
    syncBookmarkButtons();
    syncFollowButtons();
}

// Muallif ismi/rasmi eskirgan bo'lishi mumkin — joriy profildan yangilaymiz
async function hydrateAuthors(root) {
    const ids = [...new Set([...root.querySelectorAll('[data-author]')].map(e => e.dataset.author))].slice(0, 30);
    await Promise.all(ids.map(async uid => {
        const u = await getUser(uid);
        if (!u) return;
        root.querySelectorAll(`[data-author="${CSS.escape(uid)}"]`).forEach(el => {
            if (el.tagName === 'IMG') { if (u.photoURL) { el.dataset.fb = ''; el.src = avatarOf(u.photoURL, u.displayName); } }
            else if (u.displayName) el.textContent = u.displayName;
        });
    }));
}

const SVG = {
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"/></svg>'
};
function pollHTML(id, p) {
    if (!p.poll?.options?.length) return '';
    const votes = p.pollVotes || {};
    const counts = p.poll.options.map((_, i) => Object.values(votes).filter(v => v === i).length);
    const total = counts.reduce((a, b) => a + b, 0);
    const mine = votes[me?.uid];
    const ended = Date.now() > (p.poll.endsAt || 0);
    const showRes = mine !== undefined || ended;
    return `<div class="post-poll">${p.poll.options.map((o, i) => {
        const pct = total ? Math.round(counts[i] * 100 / total) : 0;
        return showRes
            ? `<div class="poll-result ${mine === i ? 'mine' : ''}"><span class="poll-bar" style="width:${pct}%"></span><span class="poll-label">${esc(o)}</span><b>${pct}%</b></div>`
            : `<button class="poll-vote" data-act="vote" data-id="${id}" data-i="${i}">${esc(o)}</button>`;
    }).join('')}<small class="poll-meta">${total} ta ovoz · ${ended ? 'yakunlangan' : 'ochiq'}</small></div>`;
}
function postHTML(id, d) {
    const authorId = d.uid || d.authorId || '';
    const name = d.authorName || 'Foydalanuvchi';
    const isLiked = d.likes?.includes(me?.uid);
    const mine = authorId === me?.uid;
    const lc = d.likes?.length || 0, cc = d.commentsCount || 0;
    const privIcon = d.privacy === 'private' ? 'fa-lock' : d.privacy === 'friends' ? 'fa-user-friends' : 'fa-globe-asia';
    const ctx = [d.feeling ? `— ${esc(d.feeling)}` : '', d.location ? `— 📍 ${esc(d.location)}` : ''].filter(Boolean).join(' ');
    const media = safeUrl(d.mediaURL) ? `<img src="${esc(safeUrl(d.mediaURL))}" class="post-media" data-act="lightbox" data-name="Post" alt="Post rasmi" loading="lazy">` : '';
    const video = safeUrl(d.videoURL) ? `<video src="${esc(safeUrl(d.videoURL))}" class="post-media" controls preload="metadata" playsinline></video>` : '';
    return `
    <article class="post-card" data-post="${id}">
        <div class="post-header">
            <div class="post-author-info">
                <img src="${esc(avatarOf(d.authorPhoto, name))}" data-name="${esc(name)}" data-author="${esc(authorId)}" class="post-avatar" data-act="profile" data-uid="${esc(authorId)}" alt="">
                <div class="post-meta">
                    <span class="post-author-name" data-author="${esc(authorId)}" data-act="profile" data-uid="${esc(authorId)}">${esc(name)}</span>${ctx ? ` <span class="post-ctx">${ctx}</span>` : ''}
                    <span class="post-time">${d.createdAt ? formatTimeAgo(toMs(d.createdAt)) : 'hozirgina'} · <i class="fas ${privIcon}"></i></span>
                </div>
            </div>
            <div class="post-header-actions">
                ${!mine && authorId ? `<button class="btn-follow" data-act="follow" data-uid="${esc(authorId)}">Obuna</button>` : ''}
                ${mine ? `<button class="btn-icon-only" data-act="delPost" data-id="${id}" title="O'chirish">${SVG.trash}</button>` : ''}
            </div>
        </div>
        <div class="post-body">
            ${d.content ? `<p class="post-text">${richText(d.content)}</p>` : ''}${media}${video}${pollHTML(id, d)}
        </div>
        <div class="post-stats"><span id="likes-stat-${id}">${lc ? `<i class="fas fa-thumbs-up"></i> ${lc}` : ''}</span>
            <span class="post-stat-comments" data-act="toggleComments" data-id="${id}">${cc ? `${cc} ta izoh` : ''}</span></div>
        <div class="post-actions">
            <button class="btn-action ${isLiked ? 'liked' : ''}" data-act="like" data-id="${id}" data-uid="${esc(authorId)}"><i class="${isLiked ? 'fas' : 'far'} fa-thumbs-up"></i> <span>Yoqdi</span></button>
            <button class="btn-action" data-act="toggleComments" data-id="${id}"><i class="far fa-comment-alt"></i> <span>Izoh</span></button>
            <button class="btn-action btn-bookmark" data-act="bookmark" data-id="${id}"><i class="far fa-bookmark"></i> <span>Saqlash</span></button>
        </div>
        <div id="comment-box-${id}" class="post-comment-section" style="display:none;">
            <div id="comments-display-${id}" class="comments-list"></div>
            <div class="comment-input-wrapper">
                <img class="comment-me" src="${esc(avatarOf(myPhoto(), myName()))}" data-name="${esc(myName())}" alt="">
                <input type="text" id="comment-input-${id}" class="comment-input" data-id="${id}" data-uid="${esc(authorId)}" placeholder="Izoh yozing..." maxlength="500" autocomplete="off">
                <button class="btn-send-comment" data-act="sendComment" data-id="${id}" data-uid="${esc(authorId)}">Yuborish</button>
            </div>
        </div>
    </article>`;
}
ACT.profile = (el) => window.viewUserProfile(el.dataset.uid);
ACT.mention = async (el) => {
    const s = await getDocs(query(collection(db, 'users'), where('username', '==', el.dataset.username.toLowerCase()), limit(1))).catch(() => null);
    if (s && !s.empty) window.viewUserProfile(s.docs[0].id); else showToast('Foydalanuvchi topilmadi', 'info');
};
ACT.tag = (el) => window.searchByTag(el.dataset.tag);
ACT.lightbox = (el) => window.openImageLightbox(el.getAttribute('src'));
window.openImageLightbox = (src) => {
    if (!safeUrl(src)) return;
    const ov = document.createElement('div');
    ov.className = 'lightbox';
    const img = document.createElement('img'); img.src = src;
    ov.appendChild(img); ov.onclick = () => ov.remove();
    document.body.appendChild(ov);
};

// ---- Like (optimistik, atomik) ----
const likeBusy = new Set();
ACT.like = async (el) => {
    if (!me) return showToast('Avval tizimga kiring!', 'error');
    const id = el.dataset.id;
    if (likeBusy.has(id)) return;
    likeBusy.add(id);
    const wasLiked = el.classList.contains('liked');
    el.classList.toggle('liked', !wasLiked);
    el.querySelector('i').className = `${wasLiked ? 'far' : 'fas'} fa-thumbs-up`;
    try {
        await updateDoc(doc(db, 'posts', id), { likes: wasLiked ? arrayRemove(me.uid) : arrayUnion(me.uid) });
        if (!wasLiked) sendNotification(el.dataset.uid, 'like', '', { postId: id });
    } catch (err) {
        console.error('Like xatosi:', err);
        el.classList.toggle('liked', wasLiked);
        el.querySelector('i').className = `${wasLiked ? 'fas' : 'far'} fa-thumbs-up`;
        showToast('Like bosilmadi', 'error');
    } finally { setTimeout(() => likeBusy.delete(id), 400); }
};

// ---- So'rovnoma ----
ACT.vote = async (el) => {
    try { await updateDoc(doc(db, 'posts', el.dataset.id), { [`pollVotes.${me.uid}`]: parseInt(el.dataset.i, 10) }); }
    catch (e) { showToast('Ovoz berilmadi', 'error'); }
};

// ---- Izohlar ----
const commentUnsubs = {}, commentCache = {}, openBoxes = new Set();
ACT.toggleComments = (el) => {
    const id = el.dataset.id, box = $(`comment-box-${id}`);
    if (!box) return;
    const open = box.style.display === 'none';
    box.style.display = open ? 'block' : 'none';
    if (open) {
        openBoxes.add(id);
        if (!commentUnsubs[id]) {
            const col = collection(db, 'posts', id, 'comments');
            const handle = (snap) => { commentCache[id] = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(a.createdAt) || Date.now()) - (toMs(b.createdAt) || Date.now())); renderComments(id); };
            commentUnsubs[id] = onSnapshot(query(col, orderBy('createdAt', 'asc')), handle, () => { commentUnsubs[id]?.(); commentUnsubs[id] = onSnapshot(col, handle); });
        } else renderComments(id);
        $(`comment-input-${id}`)?.focus();
    } else {
        openBoxes.delete(id);
        commentUnsubs[id]?.(); delete commentUnsubs[id];
    }
};
function renderComments(id) {
    const box = $(`comments-display-${id}`);
    if (!box) return;
    const list = commentCache[id] || [];
    box.innerHTML = list.length ? list.map(c => `
        <div class="comment-row">
            <img class="comment-avatar" src="${esc(avatarOf(c.userPhoto, c.userName))}" data-name="${esc(c.userName)}" alt="" data-act="profile" data-uid="${esc(c.uid)}">
            <div class="comment-bubble"><a class="comment-author" data-act="profile" data-uid="${esc(c.uid)}">${esc(c.userName || 'User')}</a> <span>${richText(c.text || '')}</span>
                <div class="comment-meta">${formatTimeAgo(toMs(c.createdAt))}${c.uid === me?.uid ? ` · <a data-act="delComment" data-id="${id}" data-cid="${c.id}">O'chirish</a>` : ''}</div></div>
        </div>`).join('') : `<p class="comment-empty">Hali izoh yo'q. Birinchi bo'ling!</p>`;
    box.scrollTop = box.scrollHeight;
}
async function sendComment(postId, authorId) {
    const input = $(`comment-input-${postId}`);
    const text = input?.value.trim();
    if (!text || !me) return;
    input.value = '';
    try {
        await addDoc(collection(db, 'posts', postId, 'comments'), {
            text, uid: me.uid, userName: myName(), userPhoto: myPhoto(), createdAt: serverTimestamp()
        });
        await updateDoc(doc(db, 'posts', postId), { commentsCount: increment(1) });
        sendNotification(authorId, 'comment', text, { postId });
        notifyMentions(text, postId);
    } catch (e) { console.error(e); input.value = text; showToast('Izoh yuborilmadi', 'error'); }
}
ACT.sendComment = (el) => sendComment(el.dataset.id, el.dataset.uid);
ACT.delComment = async (el) => {
    if (!confirm("Izohni o'chirasizmi?")) return;
    try {
        await deleteDoc(doc(db, 'posts', el.dataset.id, 'comments', el.dataset.cid));
        await updateDoc(doc(db, 'posts', el.dataset.id), { commentsCount: increment(-1) });
    } catch (e) { showToast("O'chirib bo'lmadi", 'error'); }
};
document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList?.contains('comment-input')) { e.preventDefault(); sendComment(e.target.dataset.id, e.target.dataset.uid); }
});
window.toggleCommentBox = (id) => ACT.toggleComments({ dataset: { id } });
window.sendComment = sendComment;

// ---- O'chirish ----
async function deletePostById(id) {
    const cs = await getDocs(collection(db, 'posts', id, 'comments')).catch(() => null);
    if (cs && !cs.empty) { const b = writeBatch(db); cs.docs.slice(0, 450).forEach(d => b.delete(d.ref)); await b.commit().catch(() => { }); }
    await deleteDoc(doc(db, 'posts', id));
    commentUnsubs[id]?.(); delete commentUnsubs[id]; openBoxes.delete(id);
}
ACT.delPost = async (el) => {
    if (!confirm("Bu postni o'chirishni xohlaysizmi?")) return;
    try { await deletePostById(el.dataset.id); showToast("Post o'chirildi", 'success'); }
    catch (e) { console.error(e); showToast("O'chirib bo'lmadi", 'error'); }
};
window.deletePost = (id) => ACT.delPost({ dataset: { id } });

// ---- Saqlash (bookmark, yoqish/o'chirish) ----
const myBookmarks = new Map();
function listenBookmarks() {
    L.set('bookmarks', onSnapshot(collection(db, 'users', me.uid, 'bookmarks'), snap => {
        myBookmarks.clear();
        snap.docs.forEach(d => myBookmarks.set(d.id, d.data()));
        syncBookmarkButtons();
        if (currentSection === 'bookmarks') loadBookmarks();
    }, () => { }));
}
function syncBookmarkButtons() {
    document.querySelectorAll('[data-act="bookmark"]').forEach(b => {
        const on = myBookmarks.has(b.dataset.id);
        b.classList.toggle('saved', on);
        const i = b.querySelector('i'); if (i) i.className = `${on ? 'fas' : 'far'} fa-bookmark`;
        const s = b.querySelector('span'); if (s) s.textContent = on ? 'Saqlangan' : 'Saqlash';
    });
}
ACT.bookmark = async (el) => {
    if (!me) return showToast('Avval tizimga kiring!', 'error');
    const id = el.dataset.id, ref = doc(db, 'users', me.uid, 'bookmarks', id);
    try {
        if (myBookmarks.has(id)) { await deleteDoc(ref); showToast('Saqlanganlardan olindi', 'info'); }
        else {
            const s = await getDoc(doc(db, 'posts', id));
            if (!s.exists()) return showToast('Post topilmadi', 'error');
            await setDoc(ref, { ...s.data(), savedAt: serverTimestamp() });
            showToast('Saqlandi', 'success');
        }
    } catch (e) { console.error(e); showToast('Saqlab bo\'lmadi', 'error'); }
};
window.bookmarkPost = (id) => ACT.bookmark({ dataset: { id } });

let bookmarkFilter = 'all';
async function loadBookmarks() {
    const list = $('bookmarks-list');
    if (!list || !me) return;
    const ids = [...myBookmarks.entries()].sort((a, b) => toMs(b[1].savedAt) - toMs(a[1].savedAt)).map(e => e[0]);
    if (!ids.length) { list.innerHTML = `<div class="empty-state"><div class="empty-icon"><i class="fas fa-bookmark"></i></div><p>Saqlanganlar hali yo'q</p><span>Postlarni saqlash uchun "Saqlash" tugmasini bosing</span></div>`; return; }
    const posts = (await Promise.all(ids.slice(0, 50).map(async id => {
        try { const s = await getDoc(doc(db, 'posts', id)); return s.exists() ? { id, ...s.data() } : null; } catch { return { id, ...myBookmarks.get(id) }; }
    }))).filter(Boolean).filter(p => canSee(p))
        .filter(p => bookmarkFilter === 'all' || (p.content || '').toLowerCase().includes(`#${bookmarkFilter}`));
    list.innerHTML = posts.length ? posts.map(p => postHTML(p.id, p)).join('') : `<div class="empty-state"><p>Bu to'plamda post yo'q</p></div>`;
    hydrateAuthors(list); syncBookmarkButtons(); syncFollowButtons();
}
$('collectionsRow')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.collection-chip');
    if (!chip || chip.classList.contains('add-coll')) return;
    document.querySelectorAll('.collection-chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active'); bookmarkFilter = chip.dataset.coll || 'all'; loadBookmarks();
});
window.addCollection = () => {
    const n = (prompt("To'plam nomi (hashtag bo'yicha filtrlanadi, masalan: music):") || '').trim().toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '');
    if (!n || document.querySelector(`.collection-chip[data-coll="${n}"]`)) return;
    const chip = document.createElement('div');
    chip.className = 'collection-chip'; chip.dataset.coll = n; chip.textContent = n[0].toUpperCase() + n.slice(1);
    document.querySelector('.collection-chip.add-coll').before(chip);
    showToast(`"${n}" to'plami qo'shildi — #${n} yozilgan postlar shu yerda chiqadi`, 'success');
};
window.manageCollections = window.addCollection;
window.openBookmarks = () => window.showSection('bookmarks');

// ============================================================
// CHAT
// ============================================================
const chat = {
    peerId: null, peerName: '', peerPhoto: '', chatId: null, limit: 60,
    docs: [], loaded: false, meta: null, peer: null, unsubMsgs: null, unsubMeta: null, unsubPeer: null, typingTimer: null, lastTypingWrite: 0
};
window.selectedUserId = null;
const chatBox = () => document.querySelector('.insta-chat-container');
const chatOpen = () => !!chat.peerId;
const chatVisible = () => chatOpen() && currentSection === 'chat' && !document.hidden;

let recentChats = [];   // [{id, peerId, ...data}]
function listenChats() {
    const col = collection(db, 'chats');
    listen('recentChats',
        query(col, where('participants', 'array-contains', me.uid), orderBy('lastTimestamp', 'desc')),
        query(col, where('participants', 'array-contains', me.uid)),
        (docs) => {
            recentChats = docs.map(d => {
                const c = d.data();
                return { id: d.id, ...c, peerId: (c.participants || []).find(x => x !== me.uid) };
            }).filter(c => c.peerId && (c.lastTimestamp || c.lastMessage)).sort((a, b) => (toMs(b.lastTimestamp) || Date.now()) - (toMs(a.lastTimestamp) || Date.now()));
            const unread = recentChats.reduce((s, c) => s + (c.unreadCount?.[me.uid] || 0), 0);
            const badge = $('chatBadge'), dot = $('navMsgDot');
            if (badge) { badge.textContent = unread > 99 ? '99+' : unread; badge.style.display = unread ? 'inline-block' : 'none'; }
            if (dot) { dot.textContent = unread > 9 ? '9+' : unread; dot.style.display = unread ? 'block' : 'none'; }
            if (currentSection === 'chat') renderRecentChats();
        });
}

function renderInbox() { renderRecentChats(); loadOnlineFriends(); }

async function renderRecentChats() {
    const list = $('recent-chats-list');
    if (!list) return;
    if (!recentChats.length) { list.innerHTML = `<p class="inbox-empty">Hali suhbatlar yo'q.<br>Yuqoridagi qidiruvdan odam toping yoki <b>Yangi xabar</b> tugmasini bosing.</p>`; return; }
    const users = await Promise.all(recentChats.map(c => getUser(c.peerId)));
    list.innerHTML = recentChats.map((c, i) => {
        const u = users[i];
        const name = u?.displayName || c.usersInfo?.[c.peerId]?.name || 'Suhbatdosh';
        const photo = u?.photoURL || c.usersInfo?.[c.peerId]?.photo || '';
        const unread = c.unreadCount?.[me.uid] || 0;
        const mine = c.lastSender === me.uid;
        return `<div class="chat-item ${unread ? 'unread' : ''} ${c.peerId === chat.peerId ? 'selected' : ''}" data-act="openChat" data-uid="${esc(c.peerId)}">
            <div class="chat-item-avatar"><img src="${esc(avatarOf(photo, name))}" data-name="${esc(name)}" alt="">${isOnline(u) ? '<span class="chat-item-online"></span>' : ''}</div>
            <div class="chat-item-info">
                <div class="chat-item-name">${esc(name)}<span class="chat-item-time">${c.lastTimestamp ? formatTimeAgo(toMs(c.lastTimestamp)).replace(' oldin', '') : ''}</span></div>
                <div class="chat-item-preview">${mine ? 'Siz: ' : ''}${esc(c.lastMessage || '...')}${unread ? `<span class="chat-unread-dot">${unread}</span>` : ''}</div>
            </div></div>`;
    }).join('');
}
ACT.openChat = async (el) => {
    const u = await getUser(el.dataset.uid);
    window.selectUserForChat(el.dataset.uid, u?.displayName, u?.photoURL);
};

// Online do'stlar (haqiqiy lastSeen bo'yicha)
async function loadOnlineFriends() {
    const scroll = $('onlineFriendsScroll');
    if (!scroll || !me) return;
    try {
        const s = await getDocs(query(collection(db, 'users'), limit(40)));
        const list = s.docs.filter(d => d.id !== me.uid).map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) => toMs(b.lastSeen) - toMs(a.lastSeen)).slice(0, 14);
        s.docs.forEach(d => userCache.set(d.id, { data: { id: d.id, ...d.data() }, t: Date.now() }));
        const row = $('onlineFriendsRow');
        if (row) row.style.display = list.length ? '' : 'none';
        scroll.innerHTML = list.map(u => `
            <div class="online-friend-item" data-act="openChat" data-uid="${esc(u.id)}" title="${esc(u.displayName)}">
                <div class="online-f-avatar"><img src="${esc(avatarOf(u.photoURL, u.displayName))}" data-name="${esc(u.displayName)}" alt="">${isOnline(u) ? '<span class="online-f-dot"></span>' : ''}</div>
                <span>${esc((u.displayName || 'User').split(' ')[0])}</span></div>`).join('');
    } catch (e) { console.warn('online friends', e.code || e.message); }
}

// ---- Chatni ochish ----
window.selectUserForChat = async function (userId, userName, userPhoto) {
    if (!me || !userId || userId === 'null' || userId === 'undefined') return;
    if (userId === me.uid) return showToast("O'zingizga xabar yoza olmaysiz", 'info');
    stopChatListeners();
    const u = await getUser(userId);
    chat.peerId = userId;
    chat.peerName = u?.displayName || (userName && userName !== 'undefined' ? userName : 'Foydalanuvchi');
    chat.peerPhoto = u?.photoURL || userPhoto || '';
    chat.peer = u; chat.chatId = getChatId(me.uid, userId); chat.limit = 60; chat.docs = []; chat.meta = null; chat.loaded = false;
    window.selectedUserId = userId; window.selectedUserName = chat.peerName; window.selectedUserPhoto = chat.peerPhoto;

    chatBox()?.classList.add('has-chat');
    $('main-chat-user-name').textContent = chat.peerName;
    setSafeImage($('main-chat-user-img'), chat.peerPhoto, chat.peerName);
    $('main-chat-messages').innerHTML = '<div class="chat-loading"><div class="loading-spinner"></div></div>';
    updatePeerStatus();
    closeChatEmoji();
    renderRecentChats();
    subscribeMessages();

    const chatRef = doc(db, 'chats', chat.chatId);
    chat.unsubMeta = onSnapshot(chatRef, s => {
        chat.meta = s.exists() ? s.data() : null;
        renderMessages(true);
        updateTyping();
        markChatRead();
    }, () => { });
    chat.unsubPeer = onSnapshot(doc(db, 'users', userId), s => {
        if (s.exists()) { chat.peer = { id: userId, ...s.data() }; userCache.set(userId, { data: chat.peer, t: Date.now() }); updatePeerStatus(); }
    }, () => { });
    $('mainChatInput')?.focus();
};
function subscribeMessages() {
    chat.unsubMsgs?.();
    const col = collection(db, 'chats', chat.chatId, 'messages');
    const handle = (snap) => {
        const first = !chat.loaded;
        chat.loaded = true;
        chat.docs = snap.docs.map(d => ({ id: d.id, ...d.data() })).reverse()
            .sort((a, b) => (toMs(a.timestamp) || Date.now()) - (toMs(b.timestamp) || Date.now()));
        renderMessages(first);
        markChatRead();
    };
    chat.unsubMsgs = onSnapshot(query(col, orderBy('timestamp', 'desc'), limit(chat.limit)), handle,
        () => { chat.unsubMsgs = onSnapshot(query(col, limit(chat.limit)), handle); });
}
function stopChatListeners() {
    chat.unsubMsgs?.(); chat.unsubMeta?.(); chat.unsubPeer?.();
    chat.unsubMsgs = chat.unsubMeta = chat.unsubPeer = null;
    clearTimeout(chat.typingTimer);
}
window.backToInbox = function () {
    stopChatListeners();
    chat.peerId = null; window.selectedUserId = null;
    chatBox()?.classList.remove('has-chat');
    closeChatEmoji();
    renderRecentChats();
};

function updatePeerStatus() {
    const st = $('chatStatusText'), badge = $('chatOnlineBadge');
    const online = isOnline(chat.peer);
    if (badge) badge.style.display = online ? 'block' : 'none';
    if (!st) return;
    const t = toMs(chat.peer?.lastSeen);
    st.textContent = online ? 'online' : (t ? `oxirgi marta ${formatTimeAgo(t)}` : 'offline');
    st.classList.toggle('is-online', online);
}
setInterval(() => { if (chatOpen()) updatePeerStatus(); }, 30000);

function updateTyping() {
    const el = $('typingIndicator');
    if (!el) return;
    const t = chat.meta?.typing?.[chat.peerId] || 0;
    const typing = Date.now() - t < 4000;
    el.style.display = typing ? 'flex' : 'none';
    clearTimeout(chat.typingTimer);
    if (typing) chat.typingTimer = setTimeout(updateTyping, 1500);
    if (typing) { const box = $('main-chat-messages'); if (box && nearBottom(box)) box.scrollTop = box.scrollHeight; }
}
const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 120;

// ---- Xabarlarni chizish ----
function renderMessages(forceBottom = false) {
    const box = $('main-chat-messages');
    if (!box || !chat.peerId || !chat.loaded) return;
    const wasBottom = forceBottom || nearBottom(box);
    const prevH = box.scrollHeight, prevTop = box.scrollTop;
    const peerRead = chat.meta?.lastRead?.[chat.peerId] || 0;
    let html = '', lastDay = '', lastSender = null;
    if (chat.docs.length >= chat.limit) html += `<button class="chat-load-more" data-act="olderMsgs">Oldingi xabarlarni yuklash</button>`;
    if (!chat.docs.length) html += `<div class="chat-start-note">Suhbatni boshlang — ${esc(chat.peerName)} ga salom yozing 👋</div>`;
    chat.docs.forEach((m, idx) => {
        const ms = toMs(m.timestamp) || Date.now();
        const day = dayLabel(ms);
        if (day !== lastDay) { html += `<div class="chat-day"><span>${day}</span></div>`; lastDay = day; lastSender = null; }
        const isMe = m.senderId === me.uid;
        const grouped = lastSender === m.senderId;
        lastSender = m.senderId;
        const pending = m.timestamp === null || m.timestamp === undefined;
        const seen = isMe && !pending && peerRead >= ms;
        let body;
        if (m.deleted) body = `<p class="msg-deleted"><i class="fas fa-ban"></i> Xabar o'chirildi</p>`;
        else {
            const img = m.type === 'image' && safeUrl(m.imageURL) ? `<img class="msg-image" src="${esc(safeUrl(m.imageURL))}" data-act="lightbox" alt="Rasm">` : '';
            body = `${img}${m.text ? `<p>${richText(m.text)}</p>` : ''}`;
        }
        const tick = isMe && !m.deleted ? `<span class="msg-tick ${seen ? 'seen' : ''}" title="${seen ? "Ko'rildi" : pending ? 'Yuborilmoqda' : 'Yuborildi'}"><i class="fas ${pending ? 'fa-clock' : seen ? 'fa-check-double' : 'fa-check'}"></i></span>` : '';
        html += `<div class="msg-row ${isMe ? 'me' : 'them'} ${grouped ? 'grouped' : ''}">
            ${!isMe && !grouped ? `<img class="msg-avatar" src="${esc(avatarOf(chat.peerPhoto, chat.peerName))}" data-name="${esc(chat.peerName)}" alt="">` : (!isMe ? '<span class="msg-avatar-gap"></span>' : '')}
            <div class="msg-bubble">${body}<span class="msg-time">${formatClock(ms)}${tick}</span>
                ${isMe && !m.deleted && !pending ? `<button class="msg-del" data-act="delMsg" data-id="${m.id}" title="O'chirish"><i class="fas fa-trash-alt"></i></button>` : ''}
            </div></div>`;
    });
    box.innerHTML = html;
    if (wasBottom) box.scrollTop = box.scrollHeight;
    else box.scrollTop = prevTop + (box.scrollHeight - prevH);
}
ACT.olderMsgs = () => { chat.limit += 60; const b = $('main-chat-messages'); const h = b.scrollHeight; subscribeMessages(); setTimeout(() => { b.scrollTop = b.scrollHeight - h; }, 400); };
ACT.delMsg = async (el) => {
    if (!confirm("Xabarni hamma uchun o'chirasizmi?")) return;
    try { await updateDoc(doc(db, 'chats', chat.chatId, 'messages', el.dataset.id), { deleted: true, text: '', imageURL: null }); }
    catch (e) { showToast("O'chirib bo'lmadi", 'error'); }
};

// ---- O'qildi belgisi ----
let readTimer = null;
function markChatRead() {
    if (!chatVisible()) return;
    clearTimeout(readTimer);
    readTimer = setTimeout(async () => {
        const c = recentChats.find(x => x.peerId === chat.peerId);
        const unread = c?.unreadCount?.[me.uid] || 0;
        const lastPeerMsg = [...chat.docs].reverse().find(m => m.senderId === chat.peerId);
        const myRead = chat.meta?.lastRead?.[me.uid] || 0;
        const needs = unread > 0 || (lastPeerMsg && toMs(lastPeerMsg.timestamp) > myRead);
        if (!needs || !chat.meta) return;
        try { await setDoc(doc(db, 'chats', chat.chatId), { lastRead: { [me.uid]: Date.now() }, unreadCount: { [me.uid]: 0 } }, { merge: true }); }
        catch (e) { console.warn('markChatRead', e.code); }
    }, 350);
}

// ---- Yuborish ----
let isSendingMessage = false;
async function sendChatPayload({ text = '', imageURL = null }) {
    if (!me || !chat.peerId) return false;
    const preview = imageURL ? (text ? `📷 ${text}` : '📷 Rasm') : text;
    const chatRef = doc(db, 'chats', chat.chatId);
    await setDoc(chatRef, {
        participants: [me.uid, chat.peerId],
        lastMessage: preview.slice(0, 120), lastTimestamp: serverTimestamp(), lastSender: me.uid,
        unreadCount: { [chat.peerId]: increment(1), [me.uid]: 0 },
        typing: { [me.uid]: 0 },
        usersInfo: {
            [me.uid]: { name: myName(), photo: myPhoto().startsWith('data:') ? '' : myPhoto() },
            [chat.peerId]: { name: chat.peerName, photo: chat.peerPhoto.startsWith('data:') ? '' : chat.peerPhoto }
        }
    }, { merge: true });
    await addDoc(collection(db, 'chats', chat.chatId, 'messages'), {
        text, senderId: me.uid, type: imageURL ? 'image' : 'text', imageURL, timestamp: serverTimestamp()
    });
    return true;
}
window.sendMainChatMessage = async function () {
    const input = $('mainChatInput');
    const text = input?.value.trim();
    if (!text || !chatOpen() || isSendingMessage) return;
    isSendingMessage = true;
    input.value = '';
    try { await sendChatPayload({ text }); }
    catch (err) { console.error('Xabar xatosi:', err); input.value = text; showToast('Xabar yuborilmadi', 'error'); }
    finally { isSendingMessage = false; input.focus(); }
};
$('mainChatInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); window.sendMainChatMessage(); }
});
$('mainChatInput')?.addEventListener('input', () => {
    if (!chatOpen() || Date.now() - chat.lastTypingWrite < 2500) return;
    chat.lastTypingWrite = Date.now();
    setDoc(doc(db, 'chats', chat.chatId), { participants: [me.uid, chat.peerId], typing: { [me.uid]: Date.now() } }, { merge: true }).catch(() => { });
});

// ---- Rasm yuborish (fayl / kamera) ----
function ensureChatImageInput() {
    let inp = $('chatImageInput');
    if (!inp) {
        inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.id = 'chatImageInput'; inp.hidden = true;
        document.body.appendChild(inp);
        inp.addEventListener('change', async () => {
            const f = inp.files[0]; inp.value = '';
            if (!f || !chatOpen()) return;
            try {
                showToast('Rasm yuborilmoqda...', 'info');
                const data = await compressImage(f, 900, 0.78, 600000);
                await sendChatPayload({ text: $('mainChatInput').value.trim(), imageURL: data });
                $('mainChatInput').value = '';
            } catch (e) { showToast(e.message || 'Rasm yuborilmadi', 'error'); }
        });
    }
    return inp;
}
window.openChatAttach = () => { if (!chatOpen()) return; const i = ensureChatImageInput(); i.removeAttribute('capture'); i.click(); };
window.openChatCamera = () => { if (!chatOpen()) return; const i = ensureChatImageInput(); i.setAttribute('capture', 'environment'); i.click(); };

// ---- Emoji panel ----
const EMOJIS = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😎 🤩 🥳 😏 😌 😴 🤔 🤗 😮 😢 😭 😡 🥺 😱 🙄 😬 👍 👎 👏 🙌 🙏 💪 🤝 👋 ✌️ 🤞 👌 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 🔥 ✨ 🎉 🎁 ⭐ 💯 ✅ ❌ 🚀 ☕ 🍕 🎵 📷 🇺🇿'.split(' ');
function closeChatEmoji() { $('chatEmojiPanel')?.remove(); }
window.toggleChatEmoji = () => {
    if ($('chatEmojiPanel')) return closeChatEmoji();
    const wrap = document.querySelector('.chat-input-container .input-wrapper');
    if (!wrap) return;
    const p = document.createElement('div');
    p.id = 'chatEmojiPanel'; p.className = 'chat-emoji-panel';
    p.innerHTML = EMOJIS.map(e => `<span data-act="chatEmoji" data-e="${e}">${e}</span>`).join('');
    wrap.appendChild(p);
};
ACT.chatEmoji = (el) => {
    const i = $('mainChatInput'), s = i.selectionStart ?? i.value.length, e = i.selectionEnd ?? s;
    i.value = i.value.slice(0, s) + el.dataset.e + i.value.slice(e);
    i.focus(); i.selectionStart = i.selectionEnd = s + el.dataset.e.length;
};
document.addEventListener('click', (e) => { if (!e.target.closest('#chatEmojiPanel, .emoji-btn')) closeChatEmoji(); });

window.openChatInfo = () => chatOpen() && window.viewUserProfile(chat.peerId);
window.startVoiceCall = () => showToast("Qo'ng'iroqlar hali qo'shilmagan (WebRTC + TURN server kerak)", 'info');
window.startVideoCall = window.startVoiceCall;

// ---- Qidiruv va yangi chat ----
async function searchUsers(term) {
    const t = term.trim(); if (!t) return [];
    const cap = t.replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());
    const variants = [...new Set([t, cap, t.toLowerCase()])];
    const col = collection(db, 'users');
    const qs = variants.map(v => query(col, where('displayName', '>=', v), where('displayName', '<=', v + '\uf8ff'), limit(10)));
    qs.push(query(col, where('username', '>=', t.toLowerCase().replace(/^@/, '')), where('username', '<=', t.toLowerCase().replace(/^@/, '') + '\uf8ff'), limit(10)));
    const res = await Promise.all(qs.map(q => getDocs(q).catch(() => ({ docs: [] }))));
    const seen = new Map();
    res.forEach(r => r.docs.forEach(d => { if (d.id !== me?.uid && !seen.has(d.id)) { seen.set(d.id, { id: d.id, ...d.data() }); userCache.set(d.id, { data: { id: d.id, ...d.data() }, t: Date.now() }); } }));
    return [...seen.values()];
}
function contactRow(u) {
    return `<div class="chat-item" data-act="openChat" data-uid="${esc(u.id)}">
        <div class="chat-item-avatar"><img src="${esc(avatarOf(u.photoURL, u.displayName))}" data-name="${esc(u.displayName)}" alt="">${isOnline(u) ? '<span class="chat-item-online"></span>' : ''}</div>
        <div class="chat-item-info"><div class="chat-item-name">${esc(u.displayName || 'User')}</div>
        <div class="chat-item-preview">${u.username ? '@' + esc(u.username) : esc(u.bio || 'Suhbatni boshlash...')}</div></div></div>`;
}
const searchContact = $('searchContact');
searchContact?.addEventListener('input', debounce(async () => {
    const term = searchContact.value.trim();
    const contacts = $('contactsList'), recent = $('recent-chats-list'), label = document.querySelector('.inbox-section-label');
    if (!term) { contacts.style.display = 'none'; recent.style.display = ''; if (label) label.textContent = "So'nggi suhbatlar"; return; }
    recent.style.display = 'none'; contacts.style.display = 'block'; if (label) label.textContent = 'Qidiruv natijalari';
    contacts.innerHTML = '<div class="chat-loading"><div class="loading-spinner"></div></div>';
    const users = await searchUsers(term);
    contacts.innerHTML = users.length ? users.map(contactRow).join('') : `<p class="inbox-empty">"${esc(term)}" bo'yicha hech kim topilmadi</p>`;
}, 350));
$('contactsList')?.addEventListener('click', () => {
    if (searchContact) { searchContact.value = ''; searchContact.dispatchEvent(new Event('input')); }
});
window.openNewChat = async () => {
    window.showSection('chat'); window.backToInbox();
    const contacts = $('contactsList'), recent = $('recent-chats-list'), label = document.querySelector('.inbox-section-label');
    recent.style.display = 'none'; contacts.style.display = 'block'; if (label) label.textContent = 'Yangi xabar — odamni tanlang';
    searchContact?.focus();
    const ids = [...following].slice(0, 20);
    const users = (await Promise.all(ids.map(i => getUser(i)))).filter(Boolean);
    contacts.innerHTML = users.length ? users.map(contactRow).join('') : `<p class="inbox-empty">Qidiruvga ism yoki @username yozing</p>`;
};

// ============================================================
// FOLLOW
// ============================================================
const followBusy = new Set();
async function followUser(target) {
    if (!me) return showToast('Avval tizimga kiring!', 'error');
    if (!target || target === 'undefined') return;
    if (target === me.uid) return showToast("O'zingizga obuna bo'la olmaysiz", 'info');
    if (followBusy.has(target)) return;
    followBusy.add(target);
    const was = following.has(target);
    try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', me.uid), { following: was ? arrayRemove(target) : arrayUnion(target) });
        batch.update(doc(db, 'users', target), { followers: was ? arrayRemove(me.uid) : arrayUnion(me.uid) });
        await batch.commit();
        was ? following.delete(target) : following.add(target);
        userCache.delete(target);
        syncFollowButtons();
        if (!was) { sendNotification(target, 'follow'); showToast("Obuna bo'ldingiz", 'success'); }
        else showToast('Obunadan chiqildi', 'info');
        if (currentFeed === 'following') renderFeed();
    } catch (err) { console.error('Follow xatosi:', err); showToast("Obuna amalga oshmadi", 'error'); }
    finally { setTimeout(() => followBusy.delete(target), 800); }
}
window.followUser = followUser;
ACT.follow = (el) => followUser(el.dataset.uid);
function syncFollowButtons() {
    document.querySelectorAll('[data-act="follow"]').forEach(b => {
        const f = following.has(b.dataset.uid);
        b.classList.toggle('following', f);
        if (b.classList.contains('btn-follow') || b.classList.contains('mini-follow')) b.textContent = f ? 'Obuna ✓' : 'Obuna';
        else if (b.id === 'p-modal-follow-btn') b.innerHTML = f ? '<i class="fas fa-user-check"></i> Obunasiz' : '<i class="fas fa-user-plus"></i> Obuna bo\'lish';
        else if (b.classList.contains('reel-follow-btn')) b.textContent = f ? 'Obuna ✓' : 'Obuna';
        else b.textContent = f ? 'Obunasiz' : 'Obuna';
    });
}

// ============================================================
// EXPLORE
// ============================================================
let exploreFilter = 'all', postsPool = [], poolLoadedAt = 0;
async function getPostsPool() {
    if (Date.now() - poolLoadedAt < 30000 && postsPool.length) return postsPool;
    try {
        const s = await getDocs(query(collection(db, 'posts'), orderBy('createdAt', 'desc'), limit(150)));
        postsPool = s.docs.map(d => ({ id: d.id, ...d.data() })).filter(canSee); poolLoadedAt = Date.now();
    } catch (e) { console.warn('pool', e.code); }
    return postsPool;
}
function userCardHTML(u) {
    return `<div class="user-card">
        <img src="${esc(avatarOf(u.photoURL, u.displayName))}" data-name="${esc(u.displayName)}" alt="" data-act="profile" data-uid="${esc(u.id)}">
        <div class="uc-name">${esc(u.displayName || 'Foydalanuvchi')}</div>
        <div class="uc-user">@${esc(u.username || 'user')}</div>
        <div class="uc-actions"><button class="btn-secondary small" data-act="profile" data-uid="${esc(u.id)}">Ko'rish</button>
        <button class="btn-primary small" data-act="follow" data-uid="${esc(u.id)}">Obuna</button></div></div>`;
}
const FILTER_WORDS = { tech: ['tech', 'coding', 'python', 'javascript', 'dastur', 'ai', 'it', 'code', 'developer'], music: ['music', 'musiqa', 'rap', 'gitara', 'jazz', 'fl studio', 'qo\'shiq'] };
async function renderExplore(term = '') {
    const grid = $('all-users-grid'), pg = $('explore-posts'), trend = document.querySelector('.trending-topics'), usersSec = document.querySelector('.top-users-section');
    if (!grid || !me) return;
    const f = exploreFilter, t = term.trim();
    const showUsers = ['all', 'people', 'tech', 'music'].includes(f) || (t && f !== 'posts' && f !== 'tags');
    const showPosts = ['all', 'posts', 'tech', 'music'].includes(f) && (t || f !== 'all');
    if (trend) trend.style.display = (f === 'all' || f === 'tags') && !t ? '' : 'none';
    if (usersSec) usersSec.style.display = showUsers ? '' : 'none';
    if (pg) pg.style.display = showPosts ? '' : 'none';

    if (showUsers) {
        grid.innerHTML = '<div class="empty-state"><div class="loading-spinner"></div></div>';
        let users;
        if (t && !t.startsWith('#')) users = await searchUsers(t);
        else {
            const s = await getDocs(query(collection(db, 'users'), limit(60))).catch(() => ({ docs: [] }));
            users = s.docs.filter(d => d.id !== me.uid).map(d => ({ id: d.id, ...d.data() }));
            const words = FILTER_WORDS[f];
            if (words) users = users.filter(u => words.some(w => `${u.interests || ''} ${u.bio || ''} ${u.study || ''}`.toLowerCase().includes(w)));
            users = users.slice(0, 24);
        }
        grid.innerHTML = users.length ? users.map(userCardHTML).join('') : `<div class="empty-state"><p>Hech kim topilmadi</p></div>`;
        syncFollowButtons();
    }
    if (showPosts && pg) {
        const pool = await getPostsPool();
        let items = pool;
        if (t.startsWith('#')) items = pool.filter(p => (p.tags || []).includes(t.slice(1).toLowerCase()) || (p.content || '').toLowerCase().includes(t.toLowerCase()));
        else if (t) items = pool.filter(p => (p.content || '').toLowerCase().includes(t.toLowerCase()));
        const words = FILTER_WORDS[f];
        if (words) items = items.filter(p => words.some(w => (p.content || '').toLowerCase().includes(w)));
        pg.innerHTML = `<div class="section-head"><h3>Postlar</h3></div>` + (items.length ? items.slice(0, 20).map(p => postHTML(p.id, p)).join('') : `<div class="empty-state"><p>Mos post topilmadi</p></div>`);
        hydrateAuthors(pg); syncBookmarkButtons(); syncFollowButtons();
    }
}
function loadExplore() { renderExplore($('exploreSearch')?.value || ''); loadTrending(); }
window.searchExplore = debounce((val) => renderExplore(val || ''), 350);
document.querySelectorAll('.filter-chips .chip').forEach(chip => chip.addEventListener('click', () => {
    document.querySelectorAll('.filter-chips .chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active'); exploreFilter = chip.dataset.filter || 'all';
    renderExplore($('exploreSearch')?.value || '');
}));
window.searchByTag = (tag) => {
    window.showSection('explore');
    const i = $('exploreSearch'); if (i) i.value = `#${tag}`;
    exploreFilter = 'posts';
    document.querySelectorAll('.filter-chips .chip').forEach(c => c.classList.toggle('active', c.dataset.filter === 'posts'));
    renderExplore(`#${tag}`);
};

// Haqiqiy trendlar: so'nggi postlardagi hashtaglar
async function loadTrending() {
    const pool = await getPostsPool();
    const counts = {};
    pool.forEach(p => (p.tags?.length ? p.tags : extractTags(p.content)).forEach(t => counts[t] = (counts[t] || 0) + 1));
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const html = top.length ? top.map(([t, c], i) => `
        <div class="trending-item" data-act="tag" data-tag="${esc(t)}"><span class="tag-rank">${i + 1}</span>
        <div class="tag-info"><strong>#${esc(t)}</strong><span>${c} ta post</span></div>${i === 0 ? '<i class="fas fa-fire trending-fire"></i>' : ''}</div>`).join('')
        : `<p class="muted-note">Hozircha hashtag yo'q. Postingizga #hashtag qo'shing!</p>`;
    [$('trendingList'), $('widgetTrending')].forEach(el => { if (el) el.innerHTML = html; });
}
window.loadMoreTrending = loadTrending;

// Tavsiya etilganlar (obuna bo'lmagan odamlar)
async function loadWidgets() {
    const box = $('widgetSuggest');
    if (!box || !me) return;
    try {
        const s = await getDocs(query(collection(db, 'users'), limit(30)));
        const list = s.docs.filter(d => d.id !== me.uid && !following.has(d.id)).map(d => ({ id: d.id, ...d.data() })).slice(0, 4);
        box.innerHTML = list.length ? list.map(u => `
            <div class="suggest-item"><img src="${esc(avatarOf(u.photoURL, u.displayName))}" data-name="${esc(u.displayName)}" alt="" data-act="profile" data-uid="${esc(u.id)}">
            <div class="suggest-info" data-act="profile" data-uid="${esc(u.id)}"><strong>${esc(u.displayName || 'User')}</strong><span>@${esc(u.username || 'user')}</span></div>
            <button class="mini-follow" data-act="follow" data-uid="${esc(u.id)}">Obuna</button></div>`).join('')
            : `<p class="muted-note">Hozircha tavsiya yo'q</p>`;
        syncFollowButtons();
    } catch (e) { box.innerHTML = ''; }
}

// ============================================================
// BOSHQA FOYDALANUVCHI PROFILI (modal)
// ============================================================
window.viewUserProfile = async (userId) => {
    if (!userId || userId === 'undefined' || userId === 'null') return;
    if (me && userId === me.uid) { window.showSection('profile'); return; }
    const modal = $('user-profile-modal');
    if (!modal) return;
    const u = await getUser(userId, true);
    if (!u) return showToast('Foydalanuvchi topilmadi', 'error');
    $('p-modal-name').textContent = u.displayName || 'Ismsiz';
    $('p-modal-username').textContent = `@${u.username || 'foydalanuvchi'}`;
    $('p-modal-bio').textContent = u.bio || '';
    $('p-modal-followers').textContent = u.followers?.length || 0;
    $('p-modal-following').textContent = u.following?.length || 0;
    setSafeImage($('p-modal-img'), u.photoURL, u.displayName);
    const cover = document.querySelector('#user-profile-modal .up-cover');
    if (cover) cover.style.backgroundImage = safeUrl(u.coverURL) ? `url("${safeUrl(u.coverURL)}")` : '';
    $('p-modal-posts').textContent = '…';
    getDocs(query(collection(db, 'posts'), where('uid', '==', userId))).then(s => { $('p-modal-posts').textContent = s.docs.filter(d => canSee({ id: d.id, ...d.data() })).length; }).catch(() => { $('p-modal-posts').textContent = '0'; });
    const fb = $('p-modal-follow-btn'), mb = $('p-modal-msg-btn');
    if (fb) { fb.dataset.act = 'follow'; fb.dataset.uid = userId; fb.onclick = null; }
    if (mb) mb.onclick = () => { window.closeProfileModal(); window.showSection('chat'); window.selectUserForChat(userId, u.displayName, u.photoURL); };
    syncFollowButtons();
    modal.style.display = 'flex';
};
window.closeProfileModal = () => { const m = $('user-profile-modal'); if (m) m.style.display = 'none'; };

window.showConnections = async (type, uid = me?.uid) => {
    const modal = $('connection-modal'), box = $('users-list');
    if (!modal || !box) return;
    $('modal-title').textContent = type === 'followers' ? 'Obunachilar' : 'Obunalar';
    box.innerHTML = '<div class="empty-state"><div class="loading-spinner"></div></div>';
    modal.style.display = 'flex';
    const owner = uid === me?.uid ? meData : await getUser(uid);
    const ids = (owner?.[type] || []).slice(0, 60);
    const users = (await Promise.all(ids.map(i => getUser(i)))).filter(Boolean);
    box.innerHTML = users.length ? users.map(u => `
        <div class="user-modal-item"><img src="${esc(avatarOf(u.photoURL, u.displayName))}" data-name="${esc(u.displayName)}" alt="">
        <div class="user-modal-info" data-act="profile" data-uid="${esc(u.id)}"><strong>${esc(u.displayName || 'User')}</strong><span>@${esc(u.username || 'user')}</span></div>
        ${u.id !== me.uid ? `<button class="btn-secondary small" data-act="follow" data-uid="${esc(u.id)}">Obuna</button>` : ''}</div>`).join('')
        : `<p class="muted-note" style="padding:20px;text-align:center">Hozircha hech kim yo'q.</p>`;
    syncFollowButtons();
};
ACT.profile = (el) => { $('connection-modal') && ($('connection-modal').style.display = 'none'); window.viewUserProfile(el.dataset.uid); };

// ============================================================
// O'Z PROFILIM
// ============================================================
let myPostsCache = [], profileTab = 'thoughts';
function renderProfileSection() {
    if (!meData) return;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    const g = meData.gender === 'male' ? '♂' : meData.gender === 'female' ? '♀' : '';
    set('user-profile-name', `${myName()} ${g}`.trim());
    set('user-profile-handle', meData.username ? `@${meData.username}` : '@username');
    set('user-profile-bio', meData.bio || 'Hali bio kiritilmagan...');
    set('user-display-age', meData.age ? `${meData.age} yosh` : '');
    set('user-display-city', meData.city || ''); set('user-display-study', meData.study || '');
    set('user-display-goals', meData.goals || '—'); set('user-display-interests', meData.interests || '—'); set('user-display-travel', meData.travel || '—');
    [['profileAgeChip', meData.age], ['profileCityChip', meData.city], ['profileStudyChip', meData.study]].forEach(([id, v]) => { const el = $(id); if (el) el.style.display = v ? 'inline-flex' : 'none'; });
    $('premiumBadge') && ($('premiumBadge').style.display = meData.isPremium ? 'inline-flex' : 'none');
    set('followers-count', meData.followers?.length || 0); set('following-count', meData.following?.length || 0);
    const cover = $('profileCover');
    if (cover) cover.style.backgroundImage = safeUrl(meData.coverURL) ? `url("${safeUrl(meData.coverURL)}")` : '';
    const links = $('profileLinks');
    if (links) {
        const items = [];
        if (meData.website) { const w = /^https?:\/\//.test(meData.website) ? meData.website : 'https://' + meData.website; items.push(`<a href="${esc(w)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-link"></i> ${esc(meData.website.replace(/^https?:\/\//, ''))}</a>`); }
        if (meData.github) items.push(`<a href="https://${esc(meData.github.replace(/^https?:\/\//, ''))}" target="_blank" rel="noopener noreferrer"><i class="fab fa-github"></i> GitHub</a>`);
        if (meData.telegram) items.push(`<a href="https://t.me/${esc(meData.telegram.replace(/^@/, ''))}" target="_blank" rel="noopener noreferrer"><i class="fab fa-telegram"></i> ${esc(meData.telegram)}</a>`);
        links.innerHTML = items.join('');
    }
    loadMyPosts();
}
function loadMyPosts() {
    if (!me) return;
    const col = collection(db, 'posts');
    listen('myPosts', query(col, where('uid', '==', me.uid), orderBy('createdAt', 'desc'), limit(100)), query(col, where('uid', '==', me.uid), limit(100)), (docs) => {
        myPostsCache = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(b.createdAt) || Date.now()) - (toMs(a.createdAt) || Date.now()));
        const likes = myPostsCache.reduce((s, p) => s + (p.likes?.length || 0), 0);
        const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
        set('total-likes-count', likes); set('post-count', myPostsCache.length);
        renderMyPosts();
    });
}
function renderMyPosts() {
    const grid = $('my-posts-list');
    if (!grid) return;
    const media = profileTab === 'media' || profileTab === 'reels';
    grid.classList.toggle('media-grid', media);
    let items;
    if (profileTab === 'media') items = myPostsCache.filter(p => p.mediaURL);
    else if (profileTab === 'reels') items = myPostsCache.filter(p => p.videoURL);
    else if (profileTab === 'tagged') items = myPostsCache.filter(p => (p.content || '').includes(`@${meData?.username}`) && meData?.username);
    else items = myPostsCache.filter(p => !p.mediaURL && !p.videoURL);
    if (!items.length) { grid.innerHTML = `<div class="empty-state-minimal"><i class="fas fa-pen-nib"></i><p>Bu bo'limda hali hech narsa yo'q</p></div>`; return; }
    grid.innerHTML = items.map(p => media
        ? `<div class="media-post-item" data-act="openPost" data-id="${p.id}">${p.mediaURL ? `<img src="${esc(safeUrl(p.mediaURL))}" alt="" loading="lazy">` : `<video src="${esc(safeUrl(p.videoURL))}" preload="metadata" muted></video>`}</div>`
        : `<div class="thought-bubble" data-act="openPost" data-id="${p.id}">${richText(p.content || '')}<small>${formatTimeAgo(toMs(p.createdAt))}</small></div>`).join('');
}
ACT.openPost = (el) => window.openPostModal(el.dataset.id);
document.querySelectorAll('.rivion-tabs button').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.rivion-tabs button').forEach(t => t.classList.remove('active'));
    tab.classList.add('active'); profileTab = tab.dataset.ptab; renderMyPosts();
}));
window.updateProfileDisplay = renderProfileSection;

// ---- Profil tahrirlash ----
window.openMyProfileModal = async () => {
    const modal = $('my-profile-edit-modal');
    if (!modal || !meData) return;
    const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
    ['username', 'birthdate', 'city', 'website', 'study', 'bio', 'goals', 'interests', 'travel', 'github', 'telegram'].forEach(k => set(`edit-${k}`, meData[k]));
    set('edit-display-name', meData.displayName); set('edit-gender', meData.gender || 'male');
    $('bioCharCount').textContent = ($('edit-bio').value || '').length;
    $('username-status').textContent = '';
    $('saveProfileBtn').disabled = false;
    modal.style.display = 'flex';
};
window.openMyProfileSettings = window.openMyProfileModal;
window.closeMyProfileModal = () => { const m = $('my-profile-edit-modal'); if (m) m.style.display = 'none'; };
$('edit-bio')?.addEventListener('input', function () { $('bioCharCount').textContent = this.value.length; });

const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
window.checkUsernameAvailability = debounce(async (raw) => {
    const status = $('username-status'), save = $('saveProfileBtn');
    const username = (raw || '').trim().toLowerCase();
    if (!status) return;
    if (!username) { status.textContent = ''; save.disabled = false; return; }
    if (!USERNAME_RE.test(username)) { status.textContent = '3-20 ta: a-z, 0-9, _ .'; status.style.color = 'var(--danger)'; save.disabled = true; return; }
    try {
        const s = await getDocs(query(collection(db, 'users'), where('username', '==', username)));
        const taken = s.docs.some(d => d.id !== me.uid);
        status.textContent = taken ? '✗ Band' : (username === meData?.username ? '↩ Joriy' : '✓ Bo\'sh');
        status.style.color = taken ? 'var(--danger)' : 'var(--success)';
        save.disabled = taken;
    } catch (e) { status.textContent = ''; save.disabled = false; }
}, 450);
window.updateAgeDisplay = (b) => { if (b && $('user-display-age')) $('user-display-age').textContent = `${calculateAge(b)} yosh`; };

window.saveProfileChanges = async () => {
    if (!me) return;
    const btn = $('saveProfileBtn');
    const val = (id) => ($(id)?.value || '').trim();
    const username = val('edit-username').toLowerCase().replace(/^@/, '');
    const displayName = val('edit-display-name');
    if (!displayName) return showToast('Ismingizni kiriting', 'error');
    if (username && !USERNAME_RE.test(username)) return showToast("Username noto'g'ri formatda", 'error');
    btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
    try {
        if (username && username !== meData.username) {
            const s = await getDocs(query(collection(db, 'users'), where('username', '==', username)));
            if (s.docs.some(d => d.id !== me.uid)) throw new Error('Bu username band');
        }
        const birthdate = val('edit-birthdate');
        // DIQQAT: photoURL ga tegilmaydi — avval yuklangan rasm o'chib ketmasligi uchun
        const data = {
            username, displayName, birthdate, age: calculateAge(birthdate), gender: val('edit-gender'),
            city: val('edit-city'), website: val('edit-website'), study: val('edit-study'), bio: val('edit-bio'),
            goals: val('edit-goals'), interests: val('edit-interests'), travel: val('edit-travel'),
            github: val('edit-github'), telegram: val('edit-telegram'), lastUpdate: serverTimestamp()
        };
        await setDoc(doc(db, 'users', me.uid), data, { merge: true });
        await updateProfile(me, { displayName }).catch(() => { });
        showToast('Profil yangilandi', 'success');
        window.closeMyProfileModal();
    } catch (err) { console.error(err); showToast(err.message || 'Saqlab bo\'lmadi', 'error'); }
    finally { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Saqlash'; }
};

// Avatar va muqova (siqiladi)
$('profile-upload')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !me) return;
    try {
        const data = await compressImage(f, 400, 0.85, 120000);
        await updateDoc(doc(db, 'users', me.uid), { photoURL: data });
        showToast('Profil rasmi yangilandi', 'success');
    } catch (err) { showToast(err.message || 'Rasm yuklanmadi', 'error'); }
});
$('cover-upload')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !me) return;
    try {
        const data = await compressImage(f, 1200, 0.8, 300000);
        await updateDoc(doc(db, 'users', me.uid), { coverURL: data });
        showToast('Muqova yangilandi', 'success');
    } catch (err) { showToast(err.message || 'Muqova yuklanmadi', 'error'); }
});
window.shareProfile = async () => {
    if (!me) return;
    const url = `${location.origin}${location.pathname}?u=${me.uid}`;
    try {
        if (navigator.share) await navigator.share({ title: `${myName()} — RIVION`, url });
        else { await navigator.clipboard.writeText(url); showToast('Profil havolasi nusxalandi', 'success'); }
    } catch { }
};

// ---- Premium (demo), Tahlil, Qiziqishlar ----
window.buyPremium = async () => {
    if (!me) return;
    if (meData?.isPremium) return showToast('Siz allaqachon Premium foydalanuvchisiz', 'info');
    if (!confirm('Premium (demo, bepul) ni faollashtirasizmi?')) return;
    try { await updateDoc(doc(db, 'users', me.uid), { isPremium: true, premiumSince: serverTimestamp() }); showToast('RIVION Premium faollashtirildi', 'success'); }
    catch (e) { showToast('Amalga oshmadi', 'error'); }
};
window.openAnalytics = async () => {
    if (!me) return;
    const snap = await getDocs(query(collection(db, 'posts'), where('uid', '==', me.uid))).catch(() => null);
    const ps = snap?.docs.map(d => d.data()) || [];
    const likes = ps.reduce((s, p) => s + (p.likes?.length || 0), 0), com = ps.reduce((s, p) => s + (p.commentsCount || 0), 0);
    showToast(`Postlar: ${ps.length} · Like: ${likes} · Izoh: ${com} · Obunachi: ${meData?.followers?.length || 0}`, 'info');
};
window.openInterests = () => {
    const saved = new Set(meData?.interestTags || []);
    document.querySelectorAll('.interest-tag').forEach(t => t.classList.toggle('active', saved.has(t.textContent.trim())));
    const m = $('interests-modal'); if (m) { m.style.display = 'flex'; document.body.style.overflow = 'hidden'; }
};
window.closeInterests = async () => {
    const m = $('interests-modal');
    if (!m || m.style.display === 'none') return;
    m.style.display = 'none'; document.body.style.overflow = '';
    if (!me) return;
    const tags = [...document.querySelectorAll('.interest-tag.active')].map(t => t.textContent.trim());
    try { await updateDoc(doc(db, 'users', me.uid), { interestTags: tags }); } catch { }
};
document.querySelectorAll('.interest-tag').forEach(t => t.addEventListener('click', () => t.classList.toggle('active')));
window.openInfo = () => { const m = $('info-modal'); if (m) { m.style.display = 'flex'; document.body.style.overflow = 'hidden'; } };
window.closeInfo = () => { const m = $('info-modal'); if (m) { m.style.display = 'none'; document.body.style.overflow = ''; } };
window.addHighlight = () => showToast("Highlight hali qo'shilmagan", 'info');
window.openReelsSection = () => window.showSection('reels');
window.openQuickCreate = () => { const s = $('quick-create-sheet'); if (!s) return; s.style.display = 'flex'; setTimeout(() => s.classList.add('active'), 10); };
window.closeQuickCreate = () => { const s = $('quick-create-sheet'); if (!s) return; s.classList.remove('active'); setTimeout(() => { s.style.display = 'none'; }, 300); };
$('logoutBtnDrawer')?.addEventListener('click', async () => {
    if (!confirm('Chiqmoqchimisiz?')) return;
    L.clear(); stopPresence(); stopChatListeners();
    try { await signOut(auth); } catch (e) { console.error(e); }
    location.href = 'index.html';
});

// ============================================================
// REELS
// ============================================================
let reelsCache = [], selectedReelFile = null, reelObserver = null;
const reelOpts = { comments: true };
function cleanVideoURL(url) {
    if (!url) return '';
    if (url.includes('supabase.co') && !url.includes('/object/public/')) return url.replace('/storage/v1/object/', '/storage/v1/object/public/');
    return url;
}
window.loadReels = async function () {
    const grid = $('reels-grid');
    if (!grid) return;
    grid.innerHTML = '<div class="empty-state grid-span"><div class="loading-spinner"></div></div>';
    try {
        const s = await getDocs(query(collection(db, 'reels'), orderBy('createdAt', 'desc'), limit(30)));
        reelsCache = s.docs.map(d => ({ id: d.id, ...d.data(), videoURL: cleanVideoURL(d.data().videoURL) })).filter(r => safeUrl(r.videoURL));
        if (!reelsCache.length) { grid.innerHTML = `<div class="empty-state grid-span"><p>Hali Reels yo'q. Birinchi bo'ling!</p></div>`; return; }
        grid.innerHTML = reelsCache.map(r => `
            <div class="reel-thumb" data-act="openReel" data-id="${r.id}">
                <video src="${esc(safeUrl(r.videoURL))}" muted loop playsinline preload="metadata"></video>
                <div class="reel-overlay"><span><i class="fas fa-heart"></i> ${r.likes?.length || 0}</span></div>
            </div>`).join('');
        const io = new IntersectionObserver(es => es.forEach(en => { const v = en.target.querySelector('video'); en.isIntersecting ? v.play().catch(() => { }) : v.pause(); }), { threshold: 0.6 });
        grid.querySelectorAll('.reel-thumb').forEach(t => io.observe(t));
    } catch (err) { console.error('Reels:', err); grid.innerHTML = `<div class="empty-state grid-span"><p>Yuklab bo'lmadi</p></div>`; }
};
ACT.openReel = (el) => window.viewFullReel(null, el.dataset.id);

window.viewFullReel = function (_data, docId) {
    const viewer = $('video-viewer-modal'), cont = $('reels-snap-container');
    if (!viewer || !cont) return;
    viewer.style.display = 'flex'; document.body.style.overflow = 'hidden';
    cont.innerHTML = reelsCache.map(r => {
        const liked = r.likes?.includes(me?.uid), owner = r.userId === me?.uid;
        return `<div class="snap-reel-item" id="reel-item-${r.id}">
            <video src="${esc(safeUrl(r.videoURL))}" loop playsinline class="reel-video-element"></video>
            <div class="insta-sidebar">
                <button class="action-btn ${liked ? 'liked' : ''}" data-act="likeReel" data-id="${r.id}" data-uid="${esc(r.userId)}"><i class="${liked ? 'fas' : 'far'} fa-heart"></i><span>${r.likes?.length || 0}</span></button>
                ${r.commentsEnabled === false ? '' : `<button class="action-btn" data-act="reelComments" data-id="${r.id}"><i class="fas fa-comment"></i></button>`}
                <button class="action-btn" data-act="shareReel" data-id="${r.id}"><i class="fas fa-paper-plane"></i></button>
                ${owner ? `<button class="action-btn" data-act="delReel" data-id="${r.id}"><i class="fas fa-trash"></i></button>` : ''}
            </div>
            <div class="insta-bottom-info">
                <div class="reel-user-info">
                    <img src="${esc(avatarOf(r.userAvatar, r.userName))}" data-name="${esc(r.userName)}" class="reel-avatar" alt="" data-act="profile" data-uid="${esc(r.userId)}">
                    <span class="reel-username" data-act="profile" data-uid="${esc(r.userId)}">@${esc(r.userName || 'foydalanuvchi')}</span>
                    ${owner ? '' : `<button class="reel-follow-btn" data-act="follow" data-uid="${esc(r.userId)}">Obuna</button>`}
                </div>
                <div class="reel-caption">${richText(r.caption || '')}</div>
            </div></div>`;
    }).join('');
    reelObserver?.disconnect();
    const vids = cont.querySelectorAll('.reel-video-element');
    reelObserver = new IntersectionObserver(es => es.forEach(en => {
        const v = en.target;
        if (en.isIntersecting && en.intersectionRatio >= 0.6) { vids.forEach(o => { if (o !== v) o.pause(); }); v.play().catch(() => { }); }
        else v.pause();
    }), { threshold: [0.6] });
    vids.forEach(v => reelObserver.observe(v));
    const target = $(`reel-item-${docId}`);
    if (target) cont.scrollTop = target.offsetTop;
    syncFollowButtons();
};
window.closeVideoViewer = function () {
    const v = $('video-viewer-modal');
    if (!v || v.style.display === 'none') return;
    v.style.display = 'none'; document.body.style.overflow = '';
    reelObserver?.disconnect();
    document.querySelectorAll('.reel-video-element').forEach(x => { x.pause(); x.removeAttribute('src'); });
    window.closeReelComments?.();
};
ACT.likeReel = async (el) => {
    if (!me) return showToast('Avval tizimga kiring!', 'error');
    const id = el.dataset.id, was = el.classList.contains('liked');
    const r = reelsCache.find(x => x.id === id);
    el.classList.toggle('liked', !was);
    el.querySelector('i').className = `${was ? 'far' : 'fas'} fa-heart`;
    const sp = el.querySelector('span'); sp.textContent = Math.max(0, (parseInt(sp.textContent, 10) || 0) + (was ? -1 : 1));
    try {
        await updateDoc(doc(db, 'reels', id), { likes: was ? arrayRemove(me.uid) : arrayUnion(me.uid) });
        if (r) r.likes = was ? (r.likes || []).filter(x => x !== me.uid) : [...(r.likes || []), me.uid];
        if (!was) sendNotification(el.dataset.uid, 'like', 'Reels videongiz', {});
    } catch (e) { showToast('Like bosilmadi', 'error'); el.classList.toggle('liked', was); }
};
window.likeReel = (id) => ACT.likeReel(document.querySelector(`[data-act="likeReel"][data-id="${id}"]`) || { dataset: { id }, classList: { contains: () => false, toggle() { } }, querySelector: () => ({ className: '', textContent: '0' }) });
ACT.shareReel = async (el) => {
    const r = reelsCache.find(x => x.id === el.dataset.id); if (!r) return;
    try {
        if (navigator.share) await navigator.share({ title: 'RIVION Reel', text: r.caption || '', url: r.videoURL });
        else { await navigator.clipboard.writeText(r.videoURL); showToast('Video havolasi nusxalandi', 'success'); }
    } catch { }
};
window.shareReelBtn = (id) => ACT.shareReel({ dataset: { id } });
ACT.delReel = async (el) => {
    const id = el.dataset.id, r = reelsCache.find(x => x.id === id);
    if (!r || r.userId !== me?.uid) return showToast("Faqat o'z videongizni o'chira olasiz", 'error');
    if (!confirm("Bu videoni butunlay o'chirasizmi?")) return;
    try {
        await deleteDoc(doc(db, 'reels', id));
        const path = supabasePathFromUrl(r.videoURL);
        if (path) supabase.storage.from('videos').remove([path]).catch(() => { });
        reelsCache = reelsCache.filter(x => x.id !== id);
        $(`reel-item-${id}`)?.remove();
        showToast("Video o'chirildi", 'success');
        if (!reelsCache.length) window.closeVideoViewer();
        window.loadReels();
    } catch (e) { console.error(e); showToast("O'chirib bo'lmadi", 'error'); }
};
window.deleteReel = (id) => ACT.delReel({ dataset: { id } });

// ---- Reel izohlari ----
let reelCommentsId = null;
ACT.reelComments = (el) => window.openComments(el.dataset.id);
window.openComments = (reelId) => {
    let p = $('reel-comments-panel');
    if (!p) {
        p = document.createElement('div'); p.id = 'reel-comments-panel'; p.className = 'reel-comments-panel';
        p.innerHTML = `<div class="rc-head"><b>Izohlar</b><button data-act="closeReelComments" aria-label="Yopish"><i class="fas fa-times"></i></button></div>
            <div class="rc-list" id="rc-list"></div>
            <div class="rc-input"><input type="text" id="rc-input" placeholder="Izoh yozing..." maxlength="300" autocomplete="off"><button data-act="sendReelComment"><i class="fas fa-paper-plane"></i></button></div>`;
        $('video-viewer-modal').appendChild(p);
        $('rc-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') ACT.sendReelComment(); });
    }
    reelCommentsId = reelId; p.classList.add('open');
    const col = collection(db, 'reels', reelId, 'comments');
    const render = (docs) => {
        const arr = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(a.createdAt) || Date.now()) - (toMs(b.createdAt) || Date.now()));
        $('rc-list').innerHTML = arr.length ? arr.map(c => `<div class="rc-item"><img src="${esc(avatarOf(c.userPhoto, c.userName))}" data-name="${esc(c.userName)}" alt=""><div><b>${esc(c.userName || 'User')}</b> ${esc(c.text)}<small>${formatTimeAgo(toMs(c.createdAt))}${c.uid === me?.uid ? ` · <a data-act="delReelComment" data-id="${c.id}">O'chirish</a>` : ''}</small></div></div>`).join('') : '<p class="muted-note">Hali izoh yo\'q</p>';
    };
    listen('reelComments', query(col, orderBy('createdAt', 'asc')), col, render);
};
window.closeReelComments = () => { $('reel-comments-panel')?.classList.remove('open'); L.off('reelComments'); reelCommentsId = null; };
ACT.closeReelComments = window.closeReelComments;
ACT.sendReelComment = async () => {
    const i = $('rc-input'), text = i.value.trim();
    if (!text || !reelCommentsId || !me) return;
    i.value = '';
    try { await addDoc(collection(db, 'reels', reelCommentsId, 'comments'), { text, uid: me.uid, userName: myName(), userPhoto: myPhoto().startsWith('data:') ? '' : myPhoto(), createdAt: serverTimestamp() }); }
    catch (e) { i.value = text; showToast('Izoh yuborilmadi', 'error'); }
};
ACT.delReelComment = (el) => deleteDoc(doc(db, 'reels', reelCommentsId, 'comments', el.dataset.id)).catch(() => showToast("O'chirib bo'lmadi", 'error'));

// ---- Reel yuklash ----
window.openAddReelModal = () => { const m = $('add-reel-modal'); if (m) m.style.display = 'flex'; };
window.closeAddReelModal = () => {
    const m = $('add-reel-modal'); if (!m || m.style.display === 'none') return;
    m.style.display = 'none'; selectedReelFile = null;
    const prev = $('reel-preview'); if (prev) { prev.pause?.(); prev.removeAttribute('src'); }
    if ($('video-preview-container')) $('video-preview-container').style.display = 'none';
    if ($('upload-placeholder')) $('upload-placeholder').style.display = '';
    if ($('upload-progress-container')) $('upload-progress-container').style.display = 'none';
    if ($('reel-caption')) $('reel-caption').value = ''; if ($('reelCaptionCount')) $('reelCaptionCount').textContent = '0';
    if ($('reel-file-input')) $('reel-file-input').value = '';
};
window.handleReelFile = (event) => {
    const f = event.target.files[0];
    if (!f) return;
    if (!f.type.startsWith('video/')) return showToast('Faqat video fayl tanlang', 'error');
    if (f.size > 100 * 1024 * 1024) return showToast("Video o'lchami 100MB dan oshmasligi kerak", 'error');
    selectedReelFile = f;
    const prev = $('reel-preview');
    prev.src = URL.createObjectURL(f);
    $('upload-placeholder').style.display = 'none'; $('video-preview-container').style.display = 'block';
    prev.play().catch(() => { });
};
let sharingReel = false;
window.shareReel = async () => {
    if (!me || sharingReel) return;
    if (!selectedReelFile) return showToast('Avval video tanlang', 'error');
    sharingReel = true;
    const btn = $('share-btn'); if (btn) btn.disabled = true;
    const pc = $('upload-progress-container'), pf = $('upload-progress-fill'), pt = $('progress-text');
    const step = (t, w) => { if (pc) pc.style.display = 'block'; if (pf) pf.style.width = w + '%'; if (pt) pt.textContent = t; };
    try {
        step('Boshlanmoqda...', 10);
        const { url } = await uploadVideo(selectedReelFile, step);
        step('Saqlanmoqda...', 92);
        await addDoc(collection(db, 'reels'), {
            userId: me.uid, userName: myName(), userAvatar: myPhoto().startsWith('data:') ? '' : myPhoto(),
            videoURL: url, caption: ($('reel-caption')?.value || '').trim(), commentsEnabled: reelOpts.comments,
            likes: [], createdAt: serverTimestamp()
        });
        step('Tayyor!', 100);
        showToast('Reel ulashildi', 'success');
        window.closeAddReelModal();
        window.showSection('reels');
    } catch (err) { console.error(err); showToast('Yuklab bo\'lmadi: ' + (err.message || 'xatolik'), 'error'); if (pc) pc.style.display = 'none'; }
    finally { sharingReel = false; if (btn) btn.disabled = false; }
};
document.querySelectorAll('.toggle-switch').forEach(t => t.addEventListener('click', (e) => {
    e.preventDefault(); t.classList.toggle('active');
    if (t.dataset.option === 'comments') reelOpts.comments = t.classList.contains('active');
}));
$('reel-caption')?.addEventListener('input', (e) => { const c = $('reelCaptionCount'); if (c) c.textContent = e.target.value.length; });

// ============================================================
// STORY
// ============================================================
let storyType = 'photo', storyImage = null, storyVideoFile = null, storyBg = '#1a1a2e';
let storyGroups = [], storyView = { g: 0, i: 0, timer: null };
window.openAddStory = () => { const m = $('add-story-modal'); if (m) m.style.display = 'flex'; };
window.closeAddStory = () => {
    const m = $('add-story-modal'); if (!m) return; m.style.display = 'none';
    storyImage = null; storyVideoFile = null;
    ['storyPreviewWrap', 'storyVideoPreviewWrap'].forEach(id => { const e = $(id); if (e) { e.style.display = 'none'; e.innerHTML = ''; } });
    if ($('storyTextContent')) $('storyTextContent').value = '';
};
document.querySelectorAll('.story-type').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('.story-type').forEach(b => b.classList.remove('active'));
    btn.classList.add('active'); storyType = btn.dataset.type;
    $('storyPhotoArea').style.display = storyType === 'photo' ? 'block' : 'none';
    $('storyTextArea').style.display = storyType === 'text' ? 'block' : 'none';
    $('storyVideoArea').style.display = storyType === 'video' ? 'block' : 'none';
}));
document.querySelectorAll('.story-bg-color').forEach(c => c.addEventListener('click', () => {
    document.querySelectorAll('.story-bg-color').forEach(x => x.classList.remove('active'));
    c.classList.add('active'); storyBg = c.dataset.bg;
    const ta = $('storyTextContent'); if (ta) ta.style.background = storyBg;
}));
$('storyFileInput')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
        storyImage = await compressImage(f, 1080, 0.82, 700000);
        const w = $('storyPreviewWrap'); w.style.display = 'block'; w.innerHTML = `<img src="${storyImage}" alt="Preview">`;
    } catch (err) { showToast(err.message, 'error'); }
});
$('storyVideoInput')?.addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (!f.type.startsWith('video/') || f.size > 50 * 1024 * 1024) return showToast('Video (50MB gacha) tanlang', 'error');
    storyVideoFile = f;
    const w = $('storyVideoPreviewWrap'); w.style.display = 'block'; w.innerHTML = `<video src="${URL.createObjectURL(f)}" controls muted></video>`;
});
let publishingStory = false;
window.publishStory = async () => {
    if (!me || publishingStory) return;
    const text = ($('storyTextContent')?.value || '').trim();
    if (storyType === 'photo' && !storyImage) return showToast('Rasm tanlang', 'error');
    if (storyType === 'text' && !text) return showToast('Matn kiriting', 'error');
    if (storyType === 'video' && !storyVideoFile) return showToast('Video tanlang', 'error');
    publishingStory = true; showToast('Story yuklanmoqda...', 'info');
    try {
        const data = {
            uid: me.uid, userName: myName(), userPhoto: myPhoto(), type: storyType,
            imageURL: storyType === 'photo' ? storyImage : null, videoURL: null,
            text: storyType === 'text' ? text : null, bg: storyType === 'text' ? storyBg : null,
            createdAt: serverTimestamp(), expiresAt: new Date(Date.now() + 86400000)
        };
        if (storyType === 'video') data.videoURL = (await uploadVideo(storyVideoFile)).url;
        await addDoc(collection(db, 'stories'), data);
        window.closeAddStory(); showToast('Story ulashildi', 'success'); loadStories();
    } catch (e) { console.error(e); showToast('Story yuborilmadi: ' + (e.message || ''), 'error'); }
    finally { publishingStory = false; }
};
async function loadStories() {
    const scroll = document.querySelector('#storiesContainer .stories-scroll');
    if (!scroll || !me) return;
    try {
        const since = new Date(Date.now() - 86400000);
        let docs;
        try { docs = (await getDocs(query(collection(db, 'stories'), where('createdAt', '>=', since), orderBy('createdAt', 'desc'), limit(60)))).docs; }
        catch { docs = (await getDocs(query(collection(db, 'stories'), limit(80)))).docs; }
        const items = docs.map(d => ({ id: d.id, ...d.data() })).filter(s => toMs(s.createdAt) > since.getTime()).sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
        const map = new Map();
        items.forEach(s => { if (!map.has(s.uid)) map.set(s.uid, { uid: s.uid, name: s.userName, photo: s.userPhoto, items: [] }); map.get(s.uid).items.push(s); });
        storyGroups = [...map.values()].sort((a, b) => (a.uid === me.uid ? -1 : b.uid === me.uid ? 1 : toMs(b.items.at(-1).createdAt) - toMs(a.items.at(-1).createdAt)));
        scroll.querySelectorAll('.story-item:not(.add-story)').forEach(e => e.remove());
        storyGroups.forEach((g, i) => {
            const el = document.createElement('div'); el.className = 'story-item'; el.dataset.act = 'openStory'; el.dataset.g = i;
            el.innerHTML = `<div class="story-avatar-wrap"><img src="${esc(avatarOf(g.photo, g.name))}" data-name="${esc(g.name)}" alt=""></div><span>${g.uid === me.uid ? 'Sizning' : esc((g.name || 'Story').split(' ')[0])}</span>`;
            scroll.appendChild(el);
        });
    } catch (e) { console.warn('stories', e.code || e.message); }
}
ACT.openStory = (el) => { storyView = { g: +el.dataset.g, i: 0, timer: null }; showStory(); };
function showStory() {
    clearTimeout(storyView.timer);
    const g = storyGroups[storyView.g]; if (!g) return window.closeStoryViewer();
    const s = g.items[storyView.i]; if (!s) return nextGroup();
    const modal = $('story-viewer-modal'), content = $('storyViewerContent');
    setSafeImage($('storyViewerAvatar'), g.photo, g.name);
    $('storyViewerName').textContent = g.name || 'Foydalanuvchi';
    $('storyViewerTime').textContent = formatTimeAgo(toMs(s.createdAt));
    $('storyProgressBars').innerHTML = g.items.map((_, k) => `<span class="${k < storyView.i ? 'done' : k === storyView.i ? 'active' : ''}"><i></i></span>`).join('');
    let dur = 5000;
    if (s.type === 'video' && safeUrl(s.videoURL)) {
        content.innerHTML = `<video src="${esc(safeUrl(s.videoURL))}" autoplay playsinline class="story-media"></video>`;
        const v = content.querySelector('video'); v.onended = nextStory; v.onloadedmetadata = () => { clearTimeout(storyView.timer); storyView.timer = setTimeout(nextStory, (v.duration || 10) * 1000 + 300); };
        dur = 30000;
    } else if (safeUrl(s.imageURL)) content.innerHTML = `<img src="${esc(safeUrl(s.imageURL))}" class="story-media" alt="">`;
    else { content.innerHTML = `<div class="story-text-slide" style="background:${/^[#a-z0-9(),.% -]+$/i.test(s.bg || '') ? s.bg : '#1a1a2e'}">${esc(s.text || '')}</div>`; }
    const bar = $('storyProgressBars').children[storyView.i]?.querySelector('i');
    if (bar) { bar.style.transition = 'none'; bar.style.width = '0'; void bar.offsetWidth; bar.style.transition = `width ${dur}ms linear`; bar.style.width = '100%'; }
    storyView.timer = setTimeout(nextStory, dur);
    modal.style.display = 'flex';
    // o'z storyingiz uchun o'chirish tugmasi
    let del = $('storyDelBtn');
    if (g.uid === me.uid) {
        if (!del) { del = document.createElement('button'); del.id = 'storyDelBtn'; del.className = 'story-close-btn'; del.dataset.act = 'delStory'; del.innerHTML = '<i class="fas fa-trash"></i>'; $('storyViewerTime').parentElement.after(del); }
        del.style.display = '';
    } else if (del) del.style.display = 'none';
    $('storyReplyInput').parentElement.style.display = g.uid === me.uid ? 'none' : '';
}
function nextGroup() { storyView.g++; storyView.i = 0; storyView.g < storyGroups.length ? showStory() : window.closeStoryViewer(); }
function nextStory() { const g = storyGroups[storyView.g]; if (g && storyView.i < g.items.length - 1) { storyView.i++; showStory(); } else nextGroup(); }
window.nextStory = nextStory;
window.prevStory = () => { if (storyView.i > 0) { storyView.i--; showStory(); } else if (storyView.g > 0) { storyView.g--; storyView.i = 0; showStory(); } else showStory(); };
window.closeStoryViewer = () => { clearTimeout(storyView.timer); const m = $('story-viewer-modal'); if (m) m.style.display = 'none'; const c = $('storyViewerContent'); if (c) c.innerHTML = ''; };
ACT.delStory = async () => {
    const s = storyGroups[storyView.g]?.items[storyView.i];
    if (!s || !confirm("Storyni o'chirasizmi?")) return;
    try { await deleteDoc(doc(db, 'stories', s.id)); window.closeStoryViewer(); loadStories(); showToast("Story o'chirildi", 'success'); }
    catch (e) { showToast("O'chirib bo'lmadi", 'error'); }
};
// Story javobi — chatga xabar sifatida yuboriladi
window.sendStoryReply = async () => {
    const input = $('storyReplyInput'), text = input?.value.trim(), g = storyGroups[storyView.g];
    if (!text || !g || g.uid === me.uid) return;
    input.value = '';
    const prev = { ...chat };
    try {
        const u = await getUser(g.uid);
        Object.assign(chat, { peerId: g.uid, peerName: u?.displayName || g.name, peerPhoto: u?.photoURL || g.photo || '', chatId: getChatId(me.uid, g.uid) });
        await sendChatPayload({ text: `↩ Story javobi: ${text}` });
        showToast('Javob yuborildi', 'success');
    } catch (e) { showToast('Javob yuborilmadi', 'error'); input.value = text; }
    finally { Object.assign(chat, prev); }
};
$('storyReplyInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.sendStoryReply(); });

// ============================================================
// HAMJAMIYAT (Tanishuv / Guruhlar / Tadbirlar)
// ============================================================
let commTab = 'discovery';
function loadCommunity() {
    const feed = $('discovery-feed');
    if (!feed || !me) return;
    feed.innerHTML = '<div class="empty-state"><div class="loading-spinner"></div></div>';
    if (commTab === 'groups') loadGroupsFeed(); else if (commTab === 'events') loadEventsFeed(); else loadDiscoveryFeed();
    const btn = $('commCreateBtn');
    if (btn) btn.innerHTML = `<i class="fas fa-plus"></i> ${commTab === 'groups' ? 'Guruh yaratish' : commTab === 'events' ? 'Tadbir yaratish' : "E'lon qo'yish"}`;
}
document.querySelectorAll('.feed-tabs .feed-tab[data-comm]').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.feed-tabs .feed-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active'); commTab = tab.dataset.comm; loadCommunity();
}));
window.openCommunityCreate = () => {
    if (commTab === 'groups') $('create-group-modal').style.display = 'flex';
    else if (commTab === 'events') $('create-event-modal').style.display = 'flex';
    else window.openDiscoveryModal();
};
const emptyBox = (icon, msg) => `<div class="empty-state"><div class="empty-icon"><i class="fas ${icon}"></i></div><p>${msg}</p></div>`;

// ---- Tanishuv ----
window.openDiscoveryModal = () => { const m = $('discoveryModal'); if (m) m.style.display = 'flex'; };
window.closeDiscoveryModal = () => { const m = $('discoveryModal'); if (m) m.style.display = 'none'; };
let discImage = null;
window.previewDiscoveryImage = async (event) => {
    const f = event.target.files[0]; if (!f) return;
    try {
        discImage = await compressImage(f, 900, 0.8, 500000);
        $('discoveryPreview').src = discImage; $('discoveryPreview').style.display = 'block'; $('uploadPlaceholder').style.display = 'none';
    } catch (e) { showToast(e.message, 'error'); }
};
document.querySelectorAll('.disc-tag').forEach(t => t.addEventListener('click', () => { document.querySelectorAll('.disc-tag').forEach(x => x.classList.remove('active')); t.classList.add('active'); }));
let uploadingDisc = false;
window.uploadDiscoveryPost = async () => {
    if (uploadingDisc || !me) return;
    const v = (id) => ($(id)?.value || '').trim();
    const name = v('disc-name'), nickname = v('disc-nickname'), bio = v('discoveryBio');
    if (!name || !nickname || !bio) return showToast("Ism, nikname va tavsifni to'ldiring", 'error');
    uploadingDisc = true;
    const btn = $('publishBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Yuklanmoqda...'; }
    try {
        await addDoc(collection(db, 'discovery'), {
            uid: me.uid, userPhoto: myPhoto(), name, nickname,
            age: parseInt(v('disc-age'), 10) || null, relationship: $('disc-relationship')?.value || '',
            location: v('disc-location'), bio, postImage: discImage,
            category: document.querySelector('.disc-tag.active')?.dataset.tag || 'other', createdAt: serverTimestamp()
        });
        ['disc-name', 'disc-nickname', 'disc-age', 'disc-location', 'discoveryBio', 'discoveryFile'].forEach(id => { if ($(id)) $(id).value = ''; });
        discImage = null; $('discoveryPreview').style.display = 'none'; $('uploadPlaceholder').style.display = '';
        window.closeDiscoveryModal(); showToast("E'lon joylashtirildi", 'success');
    } catch (e) { console.error(e); showToast('Xatolik: ' + e.message, 'error'); }
    finally { uploadingDisc = false; if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-rocket"></i> E\'lonlash'; } }
};
function loadDiscoveryFeed() {
    const feed = $('discovery-feed'), col = collection(db, 'discovery');
    listen('community', query(col, orderBy('createdAt', 'desc'), limit(30)), query(col, limit(30)), (docs) => {
        const items = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(b.createdAt) || Date.now()) - (toMs(a.createdAt) || Date.now()));
        if (!items.length) { feed.innerHTML = emptyBox('fa-user-friends', "Hali e'lonlar yo'q"); return; }
        feed.innerHTML = items.map(d => {
            const mine = d.uid === me.uid, name = d.name || d.userName || 'Foydalanuvchi';
            const badges = [['fa-user', name], ['fa-at', '@' + (d.nickname || 'user')], d.age ? ['fa-birthday-cake', d.age + ' yosh'] : null, d.relationship ? ['fa-heart', d.relationship] : null, d.location ? ['fa-map-marker-alt', d.location] : null].filter(Boolean);
            return `<div class="discovery-card">
                <div class="disc-head"><img src="${esc(avatarOf(d.userPhoto, name))}" data-name="${esc(name)}" alt="" data-act="profile" data-uid="${esc(d.uid)}">
                    <div><strong>${esc(name)}</strong><span>@${esc(d.nickname || 'user')} · ${formatTimeAgo(toMs(d.createdAt))}</span></div></div>
                ${safeUrl(d.postImage) ? `<img src="${esc(safeUrl(d.postImage))}" class="disc-card-image" data-act="lightbox" alt="">` : ''}
                <div class="disc-info-badge-grid">${badges.map(([i, t]) => `<div class="disc-badge"><i class="fas ${i}"></i> ${esc(t)}</div>`).join('')}</div>
                <p class="disc-bio-text">${richText(d.bio || '')}</p>
                ${d.category ? `<span class="disc-cat">${esc(d.category)}</span>` : ''}
                <div class="disc-card-actions">${mine
                    ? `<span class="disc-mine">Sizning e'loningiz</span><button class="btn-delete-discovery" data-act="delDisc" data-id="${d.id}" title="O'chirish"><i class="fas fa-trash-alt"></i></button>`
                    : `<button class="btn-interest" data-act="interest" data-uid="${esc(d.uid)}" data-name="${esc(name)}"><i class="fas fa-fire"></i> Qiziqish bildirish</button>
                       <button class="btn-secondary" data-act="follow" data-uid="${esc(d.uid)}">Obuna</button>
                       <button class="btn-secondary" data-act="openChat" data-uid="${esc(d.uid)}"><i class="fas fa-paper-plane"></i></button>`}</div></div>`;
        }).join('');
        syncFollowButtons();
    });
}
ACT.interest = async (el) => {
    if (!me) return;
    await sendNotification(el.dataset.uid, 'interest', '');
    showToast(`${el.dataset.name} ga qiziqish bildirildi`, 'success');
};
window.sendInterest = (uid, name) => ACT.interest({ dataset: { uid, name } });
ACT.delDisc = async (el) => {
    if (!confirm("E'lonni o'chirasizmi?")) return;
    try { await deleteDoc(doc(db, 'discovery', el.dataset.id)); showToast("E'lon o'chirildi", 'success'); } catch (e) { showToast("O'chirib bo'lmadi", 'error'); }
};
window.deleteDiscoveryPost = (id) => ACT.delDisc({ dataset: { id } });

// ---- Guruhlar ----
function loadGroupsFeed() {
    const feed = $('discovery-feed'), col = collection(db, 'groups');
    listen('community', query(col, orderBy('createdAt', 'desc'), limit(30)), query(col, limit(30)), (docs) => {
        const items = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(b.createdAt) || Date.now()) - (toMs(a.createdAt) || Date.now()));
        if (!items.length) { feed.innerHTML = emptyBox('fa-users', "Hozircha guruhlar yo'q. Birinchi guruhni yarating!"); return; }
        feed.innerHTML = items.map(g => {
            const members = g.members || [g.creatorId], joined = members.includes(me.uid), owner = g.creatorId === me.uid;
            return `<div class="group-card"><div class="group-content">
                <div class="group-avatar">👥</div>
                <div class="group-title-row"><h3 class="group-name">${esc(g.groupName || 'Nomisiz guruh')}</h3><span class="group-badge">${esc(g.category || 'Umumiy')}</span></div>
                <div class="group-meta"><span><i class="fas fa-users"></i> ${members.length} ta a'zo</span><span><i class="fas fa-globe"></i> ${g.type === 'private' ? 'Yopiq' : 'Ochiq'}</span></div>
                <p class="group-desc">${esc(g.description || "Tavsif yo'q")}</p>
                <div class="disc-card-actions">${owner
                    ? `<span class="disc-mine">👑 Siz asoschisiz</span><button class="btn-delete-discovery" data-act="delGroup" data-id="${g.id}"><i class="fas fa-trash-alt"></i></button>`
                    : `<button class="btn-interest ${joined ? 'joined' : ''}" data-act="joinGroup" data-id="${g.id}">${joined ? '<i class="fas fa-check"></i> A\'zosiz (chiqish)' : '<i class="fas fa-user-plus"></i> A\'zo bo\'lish'}</button>`}</div>
            </div></div>`;
        }).join('');
    });
}
ACT.joinGroup = async (el) => {
    const ref = doc(db, 'groups', el.dataset.id);
    try {
        const s = await getDoc(ref); if (!s.exists()) return;
        const joined = (s.data().members || []).includes(me.uid);
        await updateDoc(ref, { members: joined ? arrayRemove(me.uid) : arrayUnion(me.uid), membersCount: increment(joined ? -1 : 1) });
        showToast(joined ? 'Guruhdan chiqdingiz' : "Guruhga a'zo bo'ldingiz", joined ? 'info' : 'success');
    } catch (e) { showToast('Amalga oshmadi', 'error'); }
};
window.joinGroup = (id) => ACT.joinGroup({ dataset: { id } });
ACT.delGroup = async (el) => { if (confirm("Guruhni o'chirasizmi?")) deleteDoc(doc(db, 'groups', el.dataset.id)).then(() => showToast("Guruh o'chirildi", 'success')).catch(() => showToast("O'chirib bo'lmadi", 'error')); };
window.deleteGroup = (id) => ACT.delGroup({ dataset: { id } });
window.createGroup = async () => {
    const v = (id) => ($(id)?.value || '').trim();
    if (!v('grp-name')) return showToast('Guruh nomini kiriting', 'error');
    try {
        await addDoc(collection(db, 'groups'), { groupName: v('grp-name'), description: v('grp-desc'), category: v('grp-cat') || 'Umumiy', type: $('grp-type')?.value || 'public', creatorId: me.uid, members: [me.uid], membersCount: 1, createdAt: serverTimestamp() });
        $('create-group-modal').style.display = 'none'; ['grp-name', 'grp-desc', 'grp-cat'].forEach(i => $(i).value = '');
        showToast('Guruh yaratildi', 'success');
    } catch (e) { showToast('Yaratib bo\'lmadi', 'error'); }
};

// ---- Tadbirlar ----
function loadEventsFeed() {
    const feed = $('discovery-feed'), col = collection(db, 'events');
    listen('community', query(col, orderBy('createdAt', 'desc'), limit(30)), query(col, limit(30)), (docs) => {
        const items = docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toMs(b.createdAt) || Date.now()) - (toMs(a.createdAt) || Date.now()));
        if (!items.length) { feed.innerHTML = emptyBox('fa-calendar-alt', "Yaqin orada tadbir yo'q. Birinchi tadbirni yarating!"); return; }
        feed.innerHTML = items.map(ev => {
            const att = ev.attendees || [], going = att.includes(me.uid), owner = ev.creatorId === me.uid;
            return `<div class="discovery-card event-card"><span class="event-badge">📅 TADBIR</span>
                <h3 class="event-title">${esc(ev.title || 'Mavzusiz tadbir')}</h3>
                <div class="event-info"><div><i class="fas fa-clock"></i> <b>Vaqti:</b> ${esc(ev.date || 'Belgilanmagan')}</div><div><i class="fas fa-map-marker-alt"></i> <b>Joy:</b> ${esc(ev.location || 'Onlayn')}</div><div><i class="fas fa-users"></i> ${att.length} kishi qatnashadi</div></div>
                <p class="disc-bio-text">${esc(ev.description || '')}</p>
                <div class="disc-card-actions"><button class="btn-interest ${going ? 'joined' : ''}" data-act="goEvent" data-id="${ev.id}">${going ? '<i class="fas fa-check"></i> Qatnashasiz (bekor qilish)' : '<i class="fas fa-check"></i> Boraman'}</button>
                ${owner ? `<button class="btn-delete-discovery" data-act="delEvent" data-id="${ev.id}"><i class="fas fa-trash-alt"></i></button>` : ''}</div></div>`;
        }).join('');
    });
}
ACT.goEvent = async (el) => {
    const ref = doc(db, 'events', el.dataset.id);
    try {
        const s = await getDoc(ref); if (!s.exists()) return;
        const going = (s.data().attendees || []).includes(me.uid);
        await updateDoc(ref, { attendees: going ? arrayRemove(me.uid) : arrayUnion(me.uid) });
        showToast(going ? 'Qatnashish bekor qilindi' : "Tadbirga yozildingiz", going ? 'info' : 'success');
    } catch (e) { showToast('Amalga oshmadi', 'error'); }
};
window.acceptEvent = (id) => ACT.goEvent({ dataset: { id } });
ACT.delEvent = (el) => { if (confirm("Tadbirni o'chirasizmi?")) deleteDoc(doc(db, 'events', el.dataset.id)).catch(() => showToast("O'chirib bo'lmadi", 'error')); };
window.createEvent = async () => {
    const v = (id) => ($(id)?.value || '').trim();
    if (!v('evt-title')) return showToast('Tadbir nomini kiriting', 'error');
    try {
        await addDoc(collection(db, 'events'), { title: v('evt-title'), date: v('evt-date'), location: v('evt-loc'), description: v('evt-desc'), creatorId: me.uid, attendees: [me.uid], createdAt: serverTimestamp() });
        $('create-event-modal').style.display = 'none'; ['evt-title', 'evt-date', 'evt-loc', 'evt-desc'].forEach(i => $(i).value = '');
        showToast('Tadbir yaratildi', 'success');
    } catch (e) { showToast('Yaratib bo\'lmadi', 'error'); }
};

// ============================================================
// POST MODAL (batafsil ko'rinish)
// ============================================================
let openPostId = null;
window.openPostModal = async (postId) => {
    const modal = $('post-detail-modal');
    if (!modal) return;
    openPostId = postId; modal.style.display = 'flex';
    $('modal-post-media-container').innerHTML = '<div class="loading-spinner"></div>';
    $('modal-post-comments-container').innerHTML = '';
    L.off('postModalComments');
    try {
        const s = await getDoc(doc(db, 'posts', postId));
        if (!s.exists()) { modal.style.display = 'none'; return showToast('Post topilmadi (o\'chirilgan bo\'lishi mumkin)', 'info'); }
        const p = s.data();
        $('modal-post-media-container').innerHTML = safeUrl(p.mediaURL) ? `<img src="${esc(safeUrl(p.mediaURL))}" alt="">`
            : safeUrl(p.videoURL) ? `<video src="${esc(safeUrl(p.videoURL))}" controls playsinline></video>`
            : `<div class="modal-text-post">${richText(p.content || '')}</div>`;
        $('modal-post-author-info').innerHTML = `<strong>${esc(p.authorName || 'Foydalanuvchi')}</strong>${p.mediaURL && p.content ? `<p>${richText(p.content)}</p>` : ''}`;
        paintModalLike(p.likes || []);
        const col = collection(db, 'posts', postId, 'comments');
        listen('postModalComments', query(col, orderBy('createdAt', 'asc')), col, (docs) => {
            const arr = docs.map(d => d.data()).sort((a, b) => (toMs(a.createdAt) || Date.now()) - (toMs(b.createdAt) || Date.now()));
            $('modal-post-comments-container').innerHTML = arr.length ? arr.map(c => `<div class="modal-comment-item"><strong>${esc(c.userName || 'Anonim')}:</strong> <span>${richText(c.text || '')}</span></div>`).join('') : '<p class="muted-note">Hali sharhlar yo\'q</p>';
        });
    } catch (e) { console.error(e); showToast('Postni yuklab bo\'lmadi', 'error'); }
};
function paintModalLike(likes) {
    $('modal-likes-count').textContent = `${likes.length} like`;
    $('modal-like-button').innerHTML = likes.includes(me?.uid) ? '<i class="fas fa-thumbs-up"></i>' : '<i class="far fa-thumbs-up"></i>';
}
window.toggleLikePost = async () => {
    if (!me || !openPostId) return;
    const ref = doc(db, 'posts', openPostId);
    try {
        const s = await getDoc(ref), likes = s.data().likes || [], was = likes.includes(me.uid);
        await updateDoc(ref, { likes: was ? arrayRemove(me.uid) : arrayUnion(me.uid) });
        paintModalLike(was ? likes.filter(x => x !== me.uid) : [...likes, me.uid]);
        if (!was) sendNotification(s.data().uid, 'like', '', { postId: openPostId });
    } catch (e) { showToast('Like bosilmadi', 'error'); }
};
window.submitModalComment = async () => {
    const i = $('modal-comment-input'), text = i?.value.trim();
    if (!text || !openPostId || !me) return;
    i.value = '';
    try {
        await addDoc(collection(db, 'posts', openPostId, 'comments'), { text, uid: me.uid, userName: myName(), userPhoto: myPhoto(), createdAt: serverTimestamp() });
        await updateDoc(doc(db, 'posts', openPostId), { commentsCount: increment(1) });
        const s = await getDoc(doc(db, 'posts', openPostId)); sendNotification(s.data()?.uid, 'comment', text, { postId: openPostId });
    } catch (e) { i.value = text; showToast('Izoh yuborilmadi', 'error'); }
};
$('modal-comment-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.submitModalComment(); });
window.closePostModal = () => { const m = $('post-detail-modal'); if (m) m.style.display = 'none'; openPostId = null; L.off('postModalComments'); m?.querySelector('video')?.pause(); };

// ============================================================
// BOSHQA
// ============================================================
window.addEventListener('unhandledrejection', (e) => console.warn('[RIVION] unhandled:', e.reason?.code || e.reason?.message || e.reason));
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (me && h && h !== currentSection) window.showSection(h); });
window.addEventListener('beforeunload', () => L.clear());
document.body.dataset.section = 'home';
