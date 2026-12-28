(function (global) {
  'use strict';

  const ADMIN_EMAIL = 'dinhung7838@gmail.com';

  const DEFAULT_PRICING = {
    price: 49000,
    originalPrice: 199000,
    promoLabel: 'Ưu đãi mở bán',
    planLabel: 'Gói Pro trọn đời (1 lần duy nhất)',
    bankCode: 'VCB',
    bankName: 'Vietcombank',
    accountNo: '0401001477100',
    accountName: 'HO DINH HUNG'
  };

  let cachedPricing = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatVnd(amount) {
    const n = Number(amount || 0);
    return n.toLocaleString('vi-VN') + 'đ';
  }

  function formatShortK(amount) {
    const n = Number(amount || 0);
    if (n >= 1000 && n % 1000 === 0) {
      return (n / 1000) + 'K';
    }
    return formatVnd(n);
  }

  function isAdminUser(user) {
    return !!(user && user.email && user.email.toLowerCase() === ADMIN_EMAIL);
  }

  async function loadPricing(db, forceRefresh = false) {
    if (cachedPricing && !forceRefresh) return cachedPricing;
    if (!forceRefresh) {
      try {
        const raw = sessionStorage.getItem('snu_pro_pricing_cache_v1');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.price) {
            cachedPricing = { ...DEFAULT_PRICING, ...parsed };
            return cachedPricing;
          }
        }
      } catch (e) {}
    }

    if (!db) {
      cachedPricing = { ...DEFAULT_PRICING };
      return cachedPricing;
    }

    try {
      const snap = await db.collection('config').doc('pricing').get();
      if (snap.exists) {
        cachedPricing = { ...DEFAULT_PRICING, ...snap.data() };
      } else {
        cachedPricing = { ...DEFAULT_PRICING };
      }
      try {
        sessionStorage.setItem('snu_pro_pricing_cache_v1', JSON.stringify(cachedPricing));
      } catch (e) {}
    } catch (e) {
      cachedPricing = { ...DEFAULT_PRICING };
    }
    return cachedPricing;
  }

  function buildTransferMemo(user) {
    if (user && user.email) {
      return user.email.trim();
    }
    return 'GMAIL CUA BAN';
  }

  function buildVietQrUrl(pricing, user) {
    const p = { ...DEFAULT_PRICING, ...(pricing || {}) };
    const memo = buildTransferMemo(user);
    const amount = Number(p.price || 49000);
    return `https://img.vietqr.io/image/${encodeURIComponent(p.bankCode)}-${encodeURIComponent(p.accountNo)}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(p.accountName)}`;
  }

  async function checkAndSyncUserPro(db, user) {
    if (!db || !user) {
      return { isPro: false, isAdmin: false, plan: 'free', activatedAt: null };
    }

    const admin = isAdminUser(user);
    const emailLower = (user.email || '').trim().toLowerCase();
    const userRef = db.collection('users').doc(user.uid);
    const nowTs = firebase.firestore.FieldValue.serverTimestamp();

    let userData = null;
    try {
      const userSnap = await userRef.get();
      if (userSnap.exists) userData = userSnap.data();
    } catch (err) {
      console.warn('Read user doc warning:', err);
    }

    let whitelisted = false;
    if (!admin && emailLower && !(userData && userData.isPro === true)) {
      try {
        const wlSnap = await db.collection('pro_whitelist').doc(emailLower).get();
        if (wlSnap.exists) whitelisted = true;
      } catch (err) {
        console.warn('Read whitelist warning:', err);
      }
    }

    const isPro = admin || whitelisted || !!(userData && userData.isPro === true);

    try {
      if (!userData) {
        await userRef.set({
          uid: user.uid,
          email: user.email || '',
          emailLower: emailLower,
          displayName: user.displayName || '',
          photoURL: user.photoURL || '',
          isPro: isPro,
          proPlan: isPro ? 'lifetime' : 'free',
          activatedBy: admin ? 'admin' : (whitelisted ? 'whitelist' : ''),
          createdAt: nowTs,
          lastLoginAt: nowTs,
          ...(isPro ? { activatedAt: nowTs } : {})
        });
      } else if (isPro && userData.isPro !== true) {
        await userRef.set({
          email: user.email || '',
          emailLower: emailLower,
          displayName: user.displayName || '',
          photoURL: user.photoURL || '',
          isPro: true,
          proPlan: 'lifetime',
          activatedBy: admin ? 'admin' : 'whitelist',
          activatedAt: nowTs,
          lastLoginAt: nowTs
        }, { merge: true });
      } else {
        await userRef.set({
          email: user.email || '',
          emailLower: emailLower,
          displayName: user.displayName || '',
          photoURL: user.photoURL || '',
          lastLoginAt: nowTs
        }, { merge: true });
      }
    } catch (err) {
      console.warn('Sync user profile warning:', err);
    }

    return {
      isPro,
      isAdmin: admin,
      plan: isPro ? 'lifetime' : 'free',
      activatedAt: (userData && userData.activatedAt) || null
    };
  }

  async function redeemProCode(db, user, rawCode) {
    if (!db || !user) {
      throw new Error('Vui lòng đăng nhập Google trước khi nhập mã kích hoạt.');
    }
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code || code.length < 6) {
      throw new Error('Vui lòng nhập mã kích hoạt hợp lệ (ví dụ: SNU-XXXX-XXXX).');
    }

    const codeRef = db.collection('redeem_codes').doc(code);
    const codeSnap = await codeRef.get();
    if (!codeSnap.exists) {
      throw new Error('Mã kích hoạt không tồn tại. Vui lòng kiểm tra lại từng ký tự.');
    }
    const codeData = codeSnap.data();
    if (codeData.used === true) {
      throw new Error('Mã kích hoạt này đã được sử dụng trước đó.');
    }

    const userRef = db.collection('users').doc(user.uid);
    const nowTs = firebase.firestore.FieldValue.serverTimestamp();
    const batch = db.batch();

    batch.update(codeRef, {
      used: true,
      usedBy: user.uid,
      usedByEmail: user.email || '',
      usedAt: nowTs
    });

    batch.set(userRef, {
      uid: user.uid,
      email: user.email || '',
      emailLower: (user.email || '').trim().toLowerCase(),
      displayName: user.displayName || '',
      photoURL: user.photoURL || '',
      isPro: true,
      proPlan: 'lifetime',
      redeemCode: code,
      activatedBy: 'redeem_code',
      activatedAt: nowTs,
      lastLoginAt: nowTs
    }, { merge: true });

    await batch.commit();
    return { ok: true, code };
  }

  async function fetchProtectedCourse(db, bookId) {
    if (!db) throw new Error('Firebase chưa sẵn sàng.');
    const snap = await db.collection('courses').doc(bookId).get();
    if (!snap.exists) {
      throw new Error('COURSE_NOT_SEEDED');
    }
    const data = snap.data();
    if (!data || !data.unitsJson) {
      throw new Error('COURSE_DATA_EMPTY');
    }
    const units = JSON.parse(data.unitsJson);
    if (!Array.isArray(units) || units.length === 0) {
      throw new Error('COURSE_DATA_INVALID');
    }
    return units;
  }

  function copyText(text, label, toastFn) {
    const done = () => {
      if (typeof toastFn === 'function') toastFn(`Đã sao chép ${label}: ${text}`);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, cb) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    if (cb) cb();
  }

  function buildPaywallCardHtml(opts) {
    const p = { ...DEFAULT_PRICING, ...(opts.pricing || {}) };
    const user = opts.user || null;
    const book = opts.book || null;
    const isModal = !!opts.isModal;
    const memo = buildTransferMemo(user);
    const qrUrl = buildVietQrUrl(p, user);
    const showStrike = Number(p.originalPrice || 0) > Number(p.price || 0);
    const recheckFn = opts.recheckFn || 'recheckProAccess()';
    const loginFn = opts.loginFn || 'signInWithGoogle()';
    const closeHtml = isModal
      ? `<button type="button" onclick="closeProUpgradeModal()" aria-label="Đóng cửa sổ"
          class="shrink-0 w-8 h-8 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition flex items-center justify-center text-sm font-bold">✕</button>`
      : '';

    const headingTitle = book
      ? `Mở khóa ${escapeHtml(book.title)} & trọn bộ 1B–4B`
      : 'Nâng cấp gói Pro trọn đời (1B – 4B)';

    const headingSub = book
      ? `Quyển ${escapeHtml(book.code)} (${book.unitCount} bài • ${Number(book.totalCards).toLocaleString('vi-VN')} thẻ) nằm trong gói Pro. Trả 1 lần duy nhất để mở khóa toàn bộ 7 quyển từ 1B đến 4B mãi mãi.`
      : 'Trả 1 lần duy nhất để mở khóa trọn bộ 7 quyển Pro từ 1B đến 4B (62 bài học • 4.780 thẻ từ vựng có âm thanh, trắc nghiệm & đồng bộ Google).';

    const userStatusBanner = user
      ? `<div class="rounded-2xl bg-emerald-50/90 dark:bg-emerald-500/10 border border-emerald-200/80 dark:border-emerald-500/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
           <div class="min-w-0">
             <span class="text-slate-500 dark:text-slate-400">Đang đăng nhập: </span>
             <strong class="text-slate-800 dark:text-white break-all">${escapeHtml(user.email || user.displayName)}</strong>
           </div>
           <button type="button" onclick="${recheckFn}"
             class="shrink-0 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-50 transition">
             ↻ Kiểm tra lại Pro
           </button>
         </div>`
      : `<div class="rounded-2xl bg-amber-50/90 dark:bg-amber-500/10 border border-amber-200/90 dark:border-amber-500/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
           <div class="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
             <strong>Bước 1:</strong> Đăng nhập Google trước để hệ thống tạo đúng mã QR chứa Gmail của bạn và lưu quyền Pro trọn đời.
           </div>
           <button type="button" onclick="${loginFn}"
             class="shrink-0 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white text-xs font-bold shadow-sm hover:border-amber-400 transition active:scale-95">
             <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
               <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64z"/>
               <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.14-4.06 1.14-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"/>
               <path fill="#FBBC05" d="M5.29 14.28A7.21 7.21 0 0 1 4.91 12c0-.79.14-1.56.38-2.28V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.1z"/>
               <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l4 3.1C6.23 6.88 8.88 4.77 12 4.77z"/>
             </svg>
             <span>Đăng nhập Google</span>
           </button>
         </div>`;

    return `
      <div class="seoul-pro-paywall bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden text-slate-800 dark:text-slate-100">
        <!-- Header -->
        <div class="seoul-pro-paywall-head px-5 sm:px-6 pt-5 pb-4 bg-gradient-to-br from-amber-50/90 via-white to-rose-50/60 dark:from-slate-800 dark:via-slate-900 dark:to-slate-900 border-b border-slate-200/80 dark:border-slate-800">
          <div class="flex items-start justify-between gap-3">
            <div class="space-y-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 border border-amber-300/80 dark:border-amber-500/40 text-amber-900 dark:text-amber-200 text-[11px] font-extrabold">
                  👑 PRO TRỌN ĐỜI
                </span>
                ${p.promoLabel ? `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] font-bold">${escapeHtml(p.promoLabel)}</span>` : ''}
              </div>
              <h2 class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white leading-snug">
                ${headingTitle}
              </h2>
              <p class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                ${headingSub}
              </p>
            </div>
            ${closeHtml}
          </div>

          <!-- Price row -->
          <div class="mt-4 flex flex-wrap items-baseline gap-2.5">
            <span class="text-3xl font-black tracking-tight text-slate-900 dark:text-white">${formatVnd(p.price)}</span>
            ${showStrike ? `<span class="text-sm font-semibold text-slate-400 line-through">${formatVnd(p.originalPrice)}</span>` : ''}
            <span class="text-xs font-semibold text-emerald-700 dark:text-emerald-400">• Trả 1 lần, dùng mãi mãi</span>
          </div>
        </div>

        <!-- Body -->
        <div class="p-5 sm:p-6 space-y-5">
          ${userStatusBanner}

          <div class="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
            <!-- Column 1: VietQR Chuyển khoản -->
            <div class="seoul-pro-subcard rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 p-4 space-y-3">
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Quét mã VietQR để nâng cấp
                </h3>
                <span class="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">Không cần gửi bill</span>
              </div>

              <div class="qr-light-surface mx-auto w-full max-w-[235px] bg-white rounded-2xl p-2.5 border border-slate-200 shadow-sm">
                <img src="${qrUrl}" alt="Mã VietQR ${escapeHtml(p.bankName)} - ${escapeHtml(p.accountNo)}"
                  class="w-full h-auto rounded-xl block"
                  onerror="this.style.display='none'; this.nextElementSibling.classList.remove('hidden');" />
                <div class="hidden py-6 px-3 text-center text-xs text-slate-600">
                  Chuyển khoản trực tiếp theo thông tin bên dưới.
                </div>
              </div>

              <div class="space-y-2 text-xs">
                <div class="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-[10px] font-semibold text-slate-400">${escapeHtml(p.bankName)} • ${escapeHtml(p.accountName)}</div>
                    <div class="text-sm font-extrabold tracking-wide text-slate-800 dark:text-white select-all">${escapeHtml(p.accountNo)}</div>
                  </div>
                  <button type="button" onclick="SEOUL_PRO.copyText('${escapeHtml(p.accountNo)}', 'STK', typeof showToast==='function'?showToast:null)"
                    class="shrink-0 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition">
                    Sao chép
                  </button>
                </div>

                <div class="bg-white dark:bg-slate-900 rounded-xl border border-amber-200 dark:border-amber-500/40 px-3 py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-[10px] font-bold text-amber-700 dark:text-amber-300">Nội dung CK (ghi đúng Gmail của bạn)</div>
                    <div class="text-xs font-extrabold text-slate-900 dark:text-white break-all select-all">${escapeHtml(memo)}</div>
                  </div>
                  <button type="button" onclick="SEOUL_PRO.copyText('${escapeHtml(memo)}', 'nội dung CK', typeof showToast==='function'?showToast:null)"
                    class="shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-100 dark:bg-amber-500/20 hover:bg-amber-200 dark:hover:bg-amber-500/30 text-amber-900 dark:text-amber-200 text-[11px] font-bold transition">
                    Sao chép
                  </button>
                </div>
              </div>
            </div>

            <!-- Column 2: Hướng dẫn 3 bước không cần nhắn tin + Quyền lợi -->
            <div class="space-y-4">
              <div class="seoul-pro-subcard rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 p-4 space-y-3">
                <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Quy trình kích hoạt (Không cần nhắn tin)
                </h3>
                <ol class="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  <li class="flex items-start gap-2.5">
                    <span class="shrink-0 w-5 h-5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-extrabold flex items-center justify-center">1</span>
                    <span><strong>Đăng nhập Google</strong> bằng Gmail bạn muốn học trên web.</span>
                  </li>
                  <li class="flex items-start gap-2.5">
                    <span class="shrink-0 w-5 h-5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-extrabold flex items-center justify-center">2</span>
                    <span>Chuyển khoản đúng <strong>${formatVnd(p.price)}</strong> với nội dung là <strong>đúng Gmail đó</strong> (không cần nhắn tin hay gửi ảnh bill).</span>
                  </li>
                  <li class="flex items-start gap-2.5">
                    <span class="shrink-0 w-5 h-5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-extrabold flex items-center justify-center">3</span>
                    <span>Hệ thống đối chiếu theo Gmail và mở khóa trọn đời cho tài khoản của bạn. Sau khi chuyển khoản, bấm nút bên dưới để kiểm tra:</span>
                  </li>
                </ol>
                <button type="button" onclick="${recheckFn}"
                  class="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-amber-400 hover:bg-slate-800 dark:hover:bg-amber-300 text-white dark:text-slate-950 text-xs font-extrabold shadow-sm transition active:scale-[0.98]">
                  ↻ Tôi đã chuyển khoản — Kiểm tra mở khóa Pro
                </button>
              </div>

              <!-- Quyền lợi Pro -->
              <div class="seoul-pro-subcard rounded-2xl bg-white dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 p-4 space-y-2.5">
                <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Quyền lợi gói Pro trọn đời
                </h4>
                <ul class="space-y-2 text-xs text-slate-600 dark:text-slate-300">
                  <li class="flex items-start gap-2"><span class="text-emerald-500 font-bold">✓</span><span>Mở khóa trọn bộ <strong>7 quyển 1B, 2A, 2B, 3A, 3B, 4A, 4B</strong> (62 bài • 4.780 thẻ từ vựng).</span></li>
                  <li class="flex items-start gap-2"><span class="text-emerald-500 font-bold">✓</span><span>Đầy đủ 3 chế độ học: <strong>Thẻ lật 3D, Trắc nghiệm, Tổng quan</strong> + phát âm tiếng Hàn chuẩn.</span></li>
                  <li class="flex items-start gap-2"><span class="text-emerald-500 font-bold">✓</span><span>Đồng bộ tiến độ tự động theo tài khoản Google trên cả điện thoại và máy tính.</span></li>
                  <li class="flex items-start gap-2"><span class="text-emerald-500 font-bold">✓</span><span>Quyển <strong>1A (8 bài • 528 thẻ)</strong> luôn miễn phí để bạn học thử trước.</span></li>
                </ul>
                <div class="pt-1 flex flex-wrap gap-2">
                  <a href="flashcard-1a.html" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-orange-50 dark:bg-orange-500/15 border border-orange-200 dark:border-orange-500/30 text-orange-700 dark:text-orange-300 text-xs font-bold hover:opacity-90 transition">
                    Học thử 1A miễn phí →
                  </a>
                  <a href="index.html" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold hover:opacity-90 transition">
                    ← Về trang chủ 8 quyển
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function injectProStyles() {
    if (typeof document === 'undefined' || document.getElementById('seoulProThemeCss')) return;
    const style = document.createElement('style');
    style.id = 'seoulProThemeCss';
    style.textContent = `
      html.dark .seoul-pro-paywall {
        background-color: #0F172A !important;
        border-color: #334155 !important;
        color: #F1F5F9 !important;
      }
      html.dark .seoul-pro-paywall-head {
        background: linear-gradient(135deg, #1E293B 0%, #0F172A 100%) !important;
        border-color: #334155 !important;
      }
      html.dark .seoul-pro-subcard {
        background-color: #1E293B !important;
        border-color: #334155 !important;
      }
      html.dark .seoul-pro-paywall input {
        background-color: #0F172A !important;
        border-color: #475569 !important;
        color: #F8FAFC !important;
      }
      html.dark .seoul-pro-paywall .qr-light-surface {
        background-color: #FFFFFF !important;
        border-color: #E2E8F0 !important;
      }
      html.dark .seoul-pro-paywall .bg-slate-900 {
        background-color: #FBBF24 !important;
        color: #0F172A !important;
      }
    `;
    document.head.appendChild(style);
  }

  function installLockedGuards() {
    if (typeof window === 'undefined') return;
    window.addEventListener('DOMContentLoaded', () => {
      injectProStyles();
      if (typeof window.setAppMode === 'function' && document.getElementById('appMain')) {
        const origSetAppMode = window.setAppMode;
        window.setAppMode = function (mode) {
          const mainEl = document.getElementById('appMain');
          if (mainEl && mainEl.classList.contains('hidden')) {
            if (typeof window.showToast === 'function') {
              window.showToast('Vui lòng đăng nhập tài khoản Pro để mở khóa quyển này');
            }
            return;
          }
          return origSetAppMode.call(this, mode);
        };
      }

      // Tự động kiểm tra lại quyền Pro khi khách chuyển khoản xong và quay lại tab trình duyệt
      let lastAutoRecheck = 0;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        const mainEl = document.getElementById('appMain');
        const dlg = document.getElementById('proUpgradeModal');
        const isLockedScreen = (mainEl && mainEl.classList.contains('hidden')) || (dlg && dlg.open);
        if (!isLockedScreen || typeof window.recheckProAccess !== 'function') return;
        const now = Date.now();
        if (now - lastAutoRecheck > 8000) {
          lastAutoRecheck = now;
          window.recheckProAccess();
        }
      });
    });
  }

  injectProStyles();
  installLockedGuards();

  global.SEOUL_PRO = {
    ADMIN_EMAIL,
    DEFAULT_PRICING,
    escapeHtml,
    formatVnd,
    formatShortK,
    isAdminUser,
    loadPricing,
    buildTransferMemo,
    buildVietQrUrl,
    checkAndSyncUserPro,
    redeemProCode,
    fetchProtectedCourse,
    copyText,
    buildPaywallCardHtml
  };
})(window);
