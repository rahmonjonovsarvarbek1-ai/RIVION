# RIVION v3 — o'zgarishlar

## Topilgan va tuzatilgan jiddiy xatolar
- **"Ulashish" tugmasini ushlab oladigan global handler** (post yuborish bosilganda soxta Reel yaratib, post rasmini videolar bucketiga yuklardi; Reel ikki marta yuklanardi) — olib tashlandi.
- **Profilni saqlash rasmni o'chirib yuborardi** (`photoURL` auth qiymati bilan ustidan yozilardi). Google bilan kirish ham har safar ism/rasmni almashtirardi.
- **Izohlar lenta yangilangach umuman yuklanmasdi** (eskirgan listener). Endi izoh qutilari va yozilayotgan matn saqlanadi.
- **Indeks yo'q bo'lsa** chatlar, bildirishnomalar, postlarim, e'lonlar jimgina bo'sh qolardi — endi zaxira so'rov (orderBy'siz) ishlaydi.
- **XSS**: ism/rasm/URL'lar `innerHTML` ga tozalanmasdan tushardi; `onclick="...('${escapeHTML(name)}')"` ham ishonchsiz edi. Hammasi `data-act` + delegatsiyaga o'tkazildi, URL'lar tekshiriladi.
- `main.html`: `<section class="feed-area">` yopilmagan edi (o'ng vidjetlar ichida qolgan) — tuzatildi.
- Lenta auth'dan oldin chizilardi (like, "o'chirish" tugmasi ko'rinmasdi) — endi auth'dan keyin.
- `postData.displayName` (maydon `authorName`), post modalida izohlar massivdan o'qilardi (lentada subcollection) — birlashtirildi.
- Ro'yxatdan o'tishda yo'naltirish `setDoc` dan oldin ishlashi mumkin edi (`authBusy`), `updateProfile` yo'q edi.
- Service worker POST'ni keshlashga urinardi, bitta fayl topilmasa o'rnatish yiqilardi; ikki marta ro'yxatdan o'tkazilgan edi.
- `font` URL'idagi `50０` (kengaytirilgan nol), `fa-sparkles` (Pro ikonka), yo'q `assets/default-avatar.png`, yo'q PWA ikonkalari.

## Ishlamagan funksiyalar endi ishlaydi
- **Chat (to'liq qayta yozildi):** rasm yuborish (fayl/kamera), emoji paneli, "ko'rildi" belgisi, "yozmoqda...", haqiqiy online/oxirgi faollik, o'qilmagan xabarlar soni (nav + sidebar), xabarni o'chirish, sana ajratgichlari, eski xabarlarni yuklash, ism/@username bo'yicha qidiruv, Yangi xabar, profilga o'tish. Desktopda ikki panel.
- Reels izohlari, ulashish, o'chirish (Supabase fayli bilan), like, obuna tugmasi.
- Story: matn/rasm/video, foydalanuvchi bo'yicha guruhlash, progress, oldingi/keyingi, javob (chatga ketadi), o'chirish.
- Guruhga a'zo bo'lish/chiqish, tadbirga yozilish (avval faqat soxta alert edi), guruh va tadbir yaratish oynalari.
- Postga: kayfiyat, joylashuv, so'rovnoma (ovoz berish), video, hashtag/@mention, privatlik (public/friends/private), saqlash/olib tashlash, "Following"/"Trending" lentalar.
- Haqiqiy trend hashtaglar, tavsiya etilgan odamlar, Explore filtrlari va postlar qidiruvi, bildirishnoma tablari.
- Profil: muqova rasmi, havolalar, profil ulashish (`?u=uid`), qiziqishlar saqlanadi, username tekshiruvi (format + band).
- Rasmlar Firestore 1MB chegarasidan oshmasligi uchun siqiladi.
- Login sahifasi: haqiqiy username tekshiruvi, parolni tiklash, soxta statistika olib tashlandi.

## Dizayn
`main.css` va `style.css` 2013–2015 Facebook uslubida qayta yozildi (ko'k panel, tekis oq bloklar, 1px chegara). Qora rejim saqlandi (standart — yorqin).

## Hali qilinmagan / qo'lda tekshirish kerak
- Ovozli/video qo'ng'iroq (WebRTC + TURN server kerak) — tugma tushuntirish xabarini ko'rsatadi.
- Highlights; Firestore **rules** (privatlik hozir faqat klientda filtrlanadi, haqiqiy himoya uchun rules kerak).
- Yangi so'rovlar uchun tavsiya etiladigan indekslar: `chats(participants array-contains, lastTimestamp desc)`, `notifications(toUid, createdAt desc)`, `posts(uid, createdAt desc)` — yo'q bo'lsa ham zaxira ishlaydi.
- Real Firebase bilan sinab ko'rilmagan: kod sintaksis/lint va jsdom smoke testdan o'tdi, lekin brauzerda sinab ko'ring.
