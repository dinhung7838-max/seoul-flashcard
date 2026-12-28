(function (global) {
  'use strict';

  const PREFS_KEY = 'snu_learner_prefs_v1';
  const SPEEDS = [0.75, 1.0, 1.2];

  let activeAudioEl = null;
  let activeAudioBtn = null;
  let activeUtterance = null;
  let speechKeepAliveTimer = null;
  let speechWatchdogTimer = null;
  let playSessionId = 0;
  let googleFailStreak = 0;
  let toastTimer = null;
  let resetConfirmTimer = null;
  let resetPending = false;
  let lastQuizCardId = null;

  // ================= 1. TOAST =================
  function showToast(message) {
    const toast = document.getElementById('toast');
    const text = document.getElementById('toastText');
    if (!toast || !text) return;
    text.textContent = message;
    toast.classList.remove('opacity-0', 'translate-y-2');
    toast.classList.add('opacity-100', 'translate-y-0');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add('opacity-0', 'translate-y-2');
      toast.classList.remove('opacity-100', 'translate-y-0');
    }, 2600);
  }

  // ================= 2. LƯU & KHÔI PHỤC TÙY CHỌN NGƯỜI HỌC =================
  function loadLearnerPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveLearnerPrefs() {
    if (typeof state === 'undefined') return;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        voiceEngine: state.voiceEngine,
        speed: state.speed,
        autoPlay: !!state.autoPlay,
        showHint: !!state.showHint,
        reverse: !!state.reverse
      }));
    } catch (e) {}
  }

  function syncToolbarUIFromState() {
    if (typeof state === 'undefined') return;

    // Voice engine button
    const vLabel = document.getElementById('voiceEngineLabel');
    const vDot = document.getElementById('voiceEngineDot');
    if (vLabel && vDot) {
      if (state.voiceEngine === 'google') {
        vLabel.textContent = 'Google Audio';
        vDot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      } else {
        vLabel.textContent = 'Giọng Hàn chuẩn';
        vDot.className = 'w-2 h-2 rounded-full bg-brand-500';
      }
    }

    // Speed button
    const sLabel = document.getElementById('speedLabel');
    if (sLabel) {
      sLabel.textContent = state.speed === 0.75 ? '0.75x (Chậm)' : state.speed === 1.2 ? '1.2x (Nhanh)' : '1.0x';
    }

    // AutoPlay button
    const check = document.getElementById('autoPlayCheck');
    const autoBtn = document.getElementById('autoPlayBtn');
    if (check && autoBtn) {
      if (state.autoPlay) {
        check.innerHTML = '✓';
        check.className = 'w-3.5 h-3.5 rounded bg-brand-500 border border-brand-500 text-white flex items-center justify-center text-[10px] font-bold';
        autoBtn.classList.add('border-brand-300', 'bg-brand-50', 'text-brand-700');
      } else {
        check.innerHTML = '';
        check.className = 'w-3.5 h-3.5 rounded border border-slate-300 flex items-center justify-center text-[10px]';
        autoBtn.classList.remove('border-brand-300', 'bg-brand-50', 'text-brand-700');
      }
    }

    // Reverse button
    const revLabel = document.getElementById('reverseLabel');
    if (revLabel) {
      revLabel.textContent = state.reverse ? 'Việt → Hàn' : 'Hàn → Việt';
    }

    // Hint button
    const hintBtn = document.getElementById('hintBtn');
    if (hintBtn) {
      if (state.showHint) {
        hintBtn.textContent = 'Hiện phiên âm';
        hintBtn.className = 'px-3 py-1.5 rounded-xl text-xs font-semibold border border-brand-200 bg-brand-50 text-brand-700 transition';
      } else {
        hintBtn.textContent = 'Ẩn phiên âm';
        hintBtn.className = 'px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 bg-white text-slate-500 transition';
      }
    }
  }

  function applySavedPrefsToState() {
    if (typeof state === 'undefined') return;
    const prefs = loadLearnerPrefs();
    state.voiceEngine = (prefs.voiceEngine === 'google' || prefs.voiceEngine === 'auto') ? prefs.voiceEngine : 'auto';
    state.speed = SPEEDS.includes(prefs.speed) ? prefs.speed : 1.0;
    if (typeof prefs.autoPlay === 'boolean') state.autoPlay = prefs.autoPlay;
    if (typeof prefs.showHint === 'boolean') state.showHint = prefs.showHint;
    if (typeof prefs.reverse === 'boolean') state.reverse = prefs.reverse;
    syncToolbarUIFromState();
  }

  // ================= 3. LÀM SẠCH TIẾNG HÀN & CẮT ĐOẠN CHO TTS =================
  function cleanKoreanForSpeech(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';

    // Chuyển các ký hiệu ngữ pháp sách giáo khoa thành dạng tự nhiên cho TTS
    s = s
      .replace(/^\s*[-~•·→⇒]+\s*/g, '')           // bỏ dấu gạch đầu dòng/ngữ pháp ở đầu
      .replace(/\s*\/\s*/g, ', ')                 // "가다/오다" -> "가다, 오다"
      .replace(/\((?:으|이|으시|ㄴ|는|ㄹ)\)/g, (m) => m.slice(1, -1)) // "(으)ㄹ" -> "을" tự nhiên hơn là đọc ngoặc
      .replace(/\([a-zA-Z0-9\s.,:+_-]+\)/g, ' ')  // bỏ chú thích tiếng Anh/số trong ngoặc như (1), (N), (V)
      .replace(/[~•·→⇒★☆※]/g, ' ')
      .replace(/(^|\s)-+/g, ' ')                  // bỏ dấu "-" đứng đầu âm tiết ngữ pháp "-아/어"
      .replace(/\s+/g, ' ')
      .trim();

    return s;
  }

  function splitTextIntoChunks(text, maxLen = 140) {
    const cleaned = cleanKoreanForSpeech(text);
    if (!cleaned) return [];
    if (cleaned.length <= maxLen) return [cleaned];

    const sentences = cleaned.match(/[^.?!,]+[.?!,]?/g) || [cleaned];
    const chunks = [];
    let current = '';

    for (const rawPart of sentences) {
      const part = rawPart.trim();
      if (!part) continue;
      if ((current + ' ' + part).trim().length <= maxLen) {
        current = (current + ' ' + part).trim();
      } else {
        if (current) chunks.push(current);
        if (part.length <= maxLen) {
          current = part;
        } else {
          // Cắt theo khoảng trắng nếu 1 mệnh đề quá dài
          const words = part.split(' ');
          let acc = '';
          for (const w of words) {
            if ((acc + ' ' + w).trim().length <= maxLen) {
              acc = (acc + ' ' + w).trim();
            } else {
              if (acc) chunks.push(acc);
              acc = w;
            }
          }
          current = acc;
        }
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  // ================= 4. QUẢN LÝ TRẠNG THÁI NÚT LOA =================
  function clearSpeechTimers() {
    clearInterval(speechKeepAliveTimer);
    clearTimeout(speechWatchdogTimer);
    speechKeepAliveTimer = null;
    speechWatchdogTimer = null;
  }

  function setBtnAudioState(btn, status) {
    if (!btn) return;
    const iconEl = btn.querySelector('.audio-icon');
    const labelEl = btn.querySelector('.audio-label');
    if (status === 'loading') {
      btn.classList.add('opacity-85');
      btn.dataset.audioState = 'loading';
      if (iconEl) {
        iconEl.innerHTML = `<svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg>`;
      }
      if (labelEl) labelEl.textContent = 'Đang tải...';
    } else if (status === 'playing') {
      btn.classList.remove('opacity-85');
      btn.dataset.audioState = 'playing';
      if (iconEl) {
        iconEl.innerHTML = `<span class="inline-flex items-end gap-0.5 h-3.5"><span class="wave-bar w-0.5 h-3 bg-current rounded-full"></span><span class="wave-bar w-0.5 h-3.5 bg-current rounded-full"></span><span class="wave-bar w-0.5 h-2.5 bg-current rounded-full"></span></span>`;
      }
      if (labelEl) labelEl.textContent = 'Đang phát...';
    } else {
      btn.classList.remove('opacity-85');
      btn.dataset.audioState = 'idle';
      if (iconEl) {
        iconEl.innerHTML = `<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" /></svg>`;
      }
      if (labelEl && btn.dataset.defaultLabel) {
        labelEl.textContent = btn.dataset.defaultLabel;
      }
    }
  }

  function stopAllAudio() {
    playSessionId += 1;
    clearSpeechTimers();
    activeUtterance = null;

    if (activeAudioEl) {
      try {
        activeAudioEl.onplaying = null;
        activeAudioEl.onended = null;
        activeAudioEl.onerror = null;
        activeAudioEl.pause();
        activeAudioEl.removeAttribute('src');
        activeAudioEl.load();
      } catch (e) {}
      activeAudioEl = null;
    }

    if ('speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      } catch (e) {}
    }

    if (activeAudioBtn) {
      setBtnAudioState(activeAudioBtn, 'idle');
      activeAudioBtn = null;
    }
  }

  // ================= 5. CHỌN GIỌNG HÀN TỐT NHẤT (WEB SPEECH API) =================
  function getKoreanVoices() {
    if (!('speechSynthesis' in window)) return [];
    const voices = window.speechSynthesis.getVoices() || [];
    return voices.filter(v => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith('ko'));
  }

  function pickKoreanVoicesForDialogue() {
    const koVoices = getKoreanVoices();
    if (koVoices.length === 0) return { primary: null, secondary: null };

    const scoreVoice = (v) => {
      const name = (v.name || '').toLowerCase();
      if (name.includes('google') && name.includes('한국')) return 100;
      if (name.includes('natural') && (name.includes('sunhi') || name.includes('injoon'))) return 95;
      if (name.includes('google')) return 90;
      if (name.includes('sunhi') || name.includes('yuna') || name.includes('sora')) return 85;
      if (name.includes('injoon') || name.includes('heami') || name.includes('jiyun')) return 80;
      if (name.includes('samsung') || name.includes('apple')) return 75;
      return 50;
    };

    const sorted = [...koVoices].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    return {
      primary: sorted[0] || null,
      secondary: sorted[1] || sorted[0] || null
    };
  }

  function speakChunkWithBrowser(chunkText, voiceObj, pitch, sessionId) {
    return new Promise((resolve, reject) => {
      if (sessionId !== playSessionId) return resolve('cancelled');
      if (!('speechSynthesis' in window)) return reject(new Error('no_speech_api'));

      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        clearSpeechTimers();
        if (ok) resolve(val);
        else reject(new Error(val));
      };

      const startSpeak = () => {
        if (sessionId !== playSessionId) return done(true, 'cancelled');
        const u = new SpeechSynthesisUtterance(chunkText);
        u.lang = 'ko-KR';
        u.rate = (typeof state !== 'undefined' && state.speed) ? state.speed : 1.0;
        u.pitch = pitch || 1.0;
        if (voiceObj) u.voice = voiceObj;

        activeUtterance = u; // Giữ tham chiếu mạnh để tránh GC cắt ngang onend

        u.onstart = () => {
          if (sessionId === playSessionId && activeAudioBtn) {
            setBtnAudioState(activeAudioBtn, 'playing');
          }
          // Fix lỗi Chrome tự tạm dừng sau 15 giây
          clearInterval(speechKeepAliveTimer);
          speechKeepAliveTimer = setInterval(() => {
            if (sessionId !== playSessionId) {
              clearSpeechTimers();
              return;
            }
            try {
              if (window.speechSynthesis.speaking) {
                window.speechSynthesis.resume();
              }
            } catch (e) {}
          }, 9000);
        };

        u.onend = () => done(true, 'ended');
        u.onerror = (ev) => {
          const errCode = ev && ev.error ? ev.error : 'speech_error';
          if (errCode === 'interrupted' || errCode === 'canceled') {
            done(true, 'cancelled');
          } else {
            done(false, errCode);
          }
        };

        // Watchdog an toàn phòng trường hợp trình duyệt không bắn sự kiện onend
        const maxMs = Math.max(6000, chunkText.length * 220 + 4000);
        speechWatchdogTimer = setTimeout(() => done(true, 'watchdog'), maxMs);

        try {
          window.speechSynthesis.speak(u);
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch (err) {
          done(false, err && err.message ? err.message : 'speak_throw');
        }
      };

      // Trên iOS Safari phải gọi speak() đồng bộ trong click gesture; trên Desktop Chrome chờ 35ms sau cancel() để không bị nuốt tiếng
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent || '');
      if (!isIOS && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
        setTimeout(startSpeak, 35);
      } else {
        startSpeak();
      }
    });
  }

  async function playBrowserSequence(items, btnEl, sessionId) {
    const { primary, secondary } = pickKoreanVoicesForDialogue();
    if (sessionId === playSessionId && btnEl) {
      setBtnAudioState(btnEl, 'playing');
    }

    for (let i = 0; i < items.length; i++) {
      if (sessionId !== playSessionId) return true;
      const item = items[i];
      const voice = item.isSecondSpeaker ? secondary : primary;
      const pitch = item.isSecondSpeaker ? (secondary === primary ? 0.92 : 1.0) : 1.0;
      try {
        const res = await speakChunkWithBrowser(item.text, voice, pitch, sessionId);
        if (res === 'cancelled') return true;
      } catch (e) {
        return false;
      }
    }

    if (sessionId === playSessionId) {
      activeUtterance = null;
      if (activeAudioBtn === btnEl) {
        setBtnAudioState(btnEl, 'idle');
        activeAudioBtn = null;
      }
    }
    return true;
  }

  // ================= 6. GOOGLE AUDIO TTS (ỔN ĐỊNH, KHÔNG SPAM PRELOAD) =================
  function getGoogleTTSUrls(chunk) {
    const q = encodeURIComponent(chunk);
    return [
      `https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=ko&q=${q}`,
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=ko&q=${q}`
    ];
  }

  function playGoogleChunkOnce(url, sessionId) {
    return new Promise((resolve, reject) => {
      if (sessionId !== playSessionId) return resolve('cancelled');

      const audio = new Audio();
      audio.preload = 'auto';
      let settled = false;
      let started = false;

      const finish = (ok, reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        audio.onplaying = null;
        audio.onended = null;
        audio.onerror = null;
        if (ok) resolve(reason);
        else reject(new Error(reason));
      };

      const timeoutId = setTimeout(() => {
        if (!started) {
          try { audio.pause(); } catch (e) {}
          finish(false, 'timeout');
        }
      }, 1900);

      audio.playbackRate = (typeof state !== 'undefined' && state.speed) ? state.speed : 1.0;
      audio.onplaying = () => {
        started = true;
        clearTimeout(timeoutId);
        if (sessionId === playSessionId && activeAudioBtn) {
          setBtnAudioState(activeAudioBtn, 'playing');
        }
      };
      audio.onended = () => finish(true, 'ended');
      audio.onerror = () => finish(false, 'audio_error');

      audio.src = url;
      activeAudioEl = audio;

      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(err => finish(false, err && err.message ? err.message : 'play_rejected'));
      }
    });
  }

  async function playGoogleSequence(items, btnEl, sessionId) {
    for (let i = 0; i < items.length; i++) {
      if (sessionId !== playSessionId) return;
      const chunk = items[i].text;
      const urls = getGoogleTTSUrls(chunk);

      let played = false;
      if (googleFailStreak < 2) {
        for (const url of urls) {
          if (sessionId !== playSessionId) return;
          try {
            const res = await playGoogleChunkOnce(url, sessionId);
            if (res === 'cancelled') return;
            googleFailStreak = 0;
            played = true;
            break;
          } catch (e) {}
        }
      }

      if (!played) {
        googleFailStreak += 1;
        if (sessionId !== playSessionId) return;
        const remaining = items.slice(i);
        const ok = await playBrowserSequence(remaining, btnEl, sessionId);
        if (!ok && sessionId === playSessionId) {
          setBtnAudioState(btnEl, 'idle');
          showToast('Không thể phát âm lúc này. Hãy thử đổi nguồn giọng trên thanh công cụ.');
        }
        return;
      }
    }

    if (sessionId === playSessionId) {
      activeAudioEl = null;
      if (activeAudioBtn === btnEl) {
        setBtnAudioState(btnEl, 'idle');
        activeAudioBtn = null;
      }
    }
  }

  // ================= 7. HÀM PHÁT ÂM CHÍNH (CHẠM LẠI ĐỂ DỪNG) =================
  async function playKoreanAudio(text, btnEl = null, dialogueLines = null) {
    // Nếu bấm lại đúng nút đang phát -> dừng phát luôn (trải nghiệm cực tự nhiên!)
    if (btnEl && activeAudioBtn === btnEl && (btnEl.dataset.audioState === 'playing' || btnEl.dataset.audioState === 'loading')) {
      stopAllAudio();
      return;
    }

    stopAllAudio();
    const sessionId = playSessionId;
    activeAudioBtn = btnEl;

    const items = [];
    if (Array.isArray(dialogueLines) && dialogueLines.length > 0) {
      const speakers = [...new Set(dialogueLines.map(l => l.spk))];
      dialogueLines.forEach(line => {
        const isSecond = speakers.length > 1 && line.spk === speakers[1];
        const parts = splitTextIntoChunks(line.audioOverride || line.kr);
        parts.forEach(p => items.push({ text: p, isSecondSpeaker: isSecond }));
      });
    } else {
      const parts = splitTextIntoChunks(text);
      parts.forEach(p => items.push({ text: p, isSecondSpeaker: false }));
    }

    if (items.length === 0) {
      activeAudioBtn = null;
      return;
    }

    const mode = (typeof state !== 'undefined' && state.voiceEngine) ? state.voiceEngine : 'auto';
    const hasNativeKorean = getKoreanVoices().length > 0;

    // Ưu tiên Web Speech API giọng Hàn chuẩn (0ms, không bị Google 429, hoạt động tốt trên iOS/Android/Desktop)
    if (mode !== 'google' && hasNativeKorean) {
      const ok = await playBrowserSequence(items, btnEl, sessionId);
      if (!ok && sessionId === playSessionId) {
        setBtnAudioState(btnEl, 'loading');
        await playGoogleSequence(items, btnEl, sessionId);
      }
      return;
    }

    // Dùng Google Audio khi người dùng chọn thủ công HOẶC máy chưa cài gói giọng Hàn
    setBtnAudioState(btnEl, 'loading');
    await playGoogleSequence(items, btnEl, sessionId);
  }

  function preloadNearbyCards() {
    // Tắt preload ngầm hàng loạt sang translate.google.com để tránh dính giới hạn HTTP 429
    // và không làm nặng băng thông di động của người học.
  }

  // ================= 8. ĐIỀU KHIỂN THÔNG MINH & UX TỐI ƯU =================
  function toggleVoiceEngine() {
    stopAllAudio();
    googleFailStreak = 0;
    state.voiceEngine = state.voiceEngine === 'google' ? 'auto' : 'google';
    saveLearnerPrefs();
    syncToolbarUIFromState();
    showToast(
      state.voiceEngine === 'google'
        ? 'Đã chuyển sang Google Audio (Online)'
        : 'Đã chuyển sang Giọng Hàn chuẩn (0ms, siêu mượt)'
    );
  }

  function toggleSpeed() {
    const idx = SPEEDS.indexOf(state.speed);
    state.speed = SPEEDS[(idx + 1) % SPEEDS.length];
    saveLearnerPrefs();
    syncToolbarUIFromState();
    const msg = state.speed === 0.75
      ? 'Tốc độ đọc chậm cho người mới (0.75x)'
      : state.speed === 1.2
        ? 'Tốc độ đọc nhanh luyện phản xạ (1.2x)'
        : 'Tốc độ đọc chuẩn tự nhiên (1.0x)';
    showToast(msg);
  }

  function toggleAutoPlay() {
    state.autoPlay = !state.autoPlay;
    saveLearnerPrefs();
    syncToolbarUIFromState();
    showToast(state.autoPlay ? 'Đã bật tự phát âm khi học thẻ' : 'Đã tắt tự phát âm');
  }

  function scrollActiveUnitTabIntoView() {
    const tabs = document.getElementById('unitTabs');
    if (!tabs) return;
    const activeBtn = tabs.querySelector('button.bg-gradient-to-r');
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      try {
        activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      } catch (e) {}
    }
  }

  function installUxEnhancements() {
    applySavedPrefsToState();

    // 1. Lưu cài đặt khi đổi chiều thẻ hoặc ẩn/hiện phiên âm
    if (typeof global.toggleReverse === 'function') {
      const origRev = global.toggleReverse;
      global.toggleReverse = function () {
        origRev.apply(this, arguments);
        saveLearnerPrefs();
      };
    }
    if (typeof global.toggleHint === 'function') {
      const origHint = global.toggleHint;
      global.toggleHint = function () {
        origHint.apply(this, arguments);
        saveLearnerPrefs();
      };
    }

    // 2. Tự phát âm thông minh: ở chế độ Việt -> Hàn không lộ tiếng Hàn ở mặt trước, mà tự đọc khi lật!
    if (typeof global.autoPlayCurrentCard === 'function') {
      const origAuto = global.autoPlayCurrentCard;
      global.autoPlayCurrentCard = function () {
        if (typeof state !== 'undefined' && state.reverse && !state.flipped) return;
        return origAuto.apply(this, arguments);
      };
    }
    if (typeof global.flipCard === 'function') {
      const origFlip = global.flipCard;
      global.flipCard = function () {
        origFlip.apply(this, arguments);
        if (typeof state !== 'undefined' && state.autoPlay && state.reverse && state.flipped) {
          const card = state.deck[state.index];
          if (card) {
            const btn = document.getElementById('backAudioBtn');
            if (card.isDialogue) playKoreanAudio('', btn, card.lines);
            else playKoreanAudio(card.audioText || card.kr, btn);
          }
        }
      };
    }

    // 3. Bảo vệ nút "Đặt lại" bằng xác nhận 2 chạm (tránh bấm nhầm mất tiến độ)
    if (typeof global.resetProgress === 'function') {
      const origReset = global.resetProgress;
      const resetBtn = document.querySelector('button[onclick="resetProgress()"]');
      global.resetProgress = function () {
        if (!resetPending) {
          resetPending = true;
          if (resetBtn) {
            resetBtn.dataset.origText = resetBtn.textContent;
            resetBtn.textContent = 'Xác nhận xóa?';
            resetBtn.classList.add('text-rose-600', 'font-bold');
          }
          showToast('Bấm "Xác nhận xóa?" lần nữa trong 4 giây để đặt lại bài này');
          clearTimeout(resetConfirmTimer);
          resetConfirmTimer = setTimeout(() => {
            resetPending = false;
            if (resetBtn) {
              resetBtn.textContent = resetBtn.dataset.origText || 'Đặt lại';
              resetBtn.classList.remove('text-rose-600', 'font-bold');
            }
          }, 4000);
          return;
        }
        clearTimeout(resetConfirmTimer);
        resetPending = false;
        if (resetBtn) {
          resetBtn.textContent = resetBtn.dataset.origText || 'Đặt lại';
          resetBtn.classList.remove('text-rose-600', 'font-bold');
        }
        return origReset.apply(this, arguments);
      };
    }

    // 4. Tự động cuộn tab bài học đang chọn vào tầm nhìn
    if (typeof global.renderUnitTabs === 'function') {
      const origRenderUnits = global.renderUnitTabs;
      global.renderUnitTabs = function () {
        const res = origRenderUnits.apply(this, arguments);
        requestAnimationFrame(scrollActiveUnitTabIntoView);
        return res;
      };
    }

    // 5. Không lặp lại y hệt câu hỏi vừa làm trong chế độ Trắc nghiệm
    if (typeof global.nextQuizQuestion === 'function') {
      const origQuiz = global.nextQuizQuestion;
      global.nextQuizQuestion = function () {
        origQuiz.apply(this, arguments);
        if (typeof state !== 'undefined' && state.quizCurrent && state.quizCurrent.target) {
          if (state.quizCurrent.target.id === lastQuizCardId && typeof CARDS !== 'undefined' && CARDS.length > 5) {
            origQuiz.apply(this, arguments);
          }
          if (state.quizCurrent && state.quizCurrent.target) {
            lastQuizCardId = state.quizCurrent.target.id;
          }
        }
      };
    }

    // 6. Phím tắt cho chế độ Trắc nghiệm (1-4 chọn đáp án, A nghe lại, Enter/Space sang câu tiếp)
    document.addEventListener('keydown', (e) => {
      if (typeof state === 'undefined' || state.appMode !== 'quiz') return;
      const mainEl = document.getElementById('appMain');
      if (mainEl && mainEl.classList.contains('hidden')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if (['1', '2', '3', '4'].includes(e.key) && !state.quizAnswered) {
        const idx = parseInt(e.key, 10) - 1;
        const optBtn = document.getElementById('quizOpt' + idx);
        if (optBtn && !optBtn.disabled) {
          e.preventDefault();
          optBtn.click();
        }
      } else if ((e.code === 'Space' || e.code === 'Enter') && state.quizAnswered) {
        const nextBtn = document.getElementById('quizNextBtn');
        if (nextBtn && !nextBtn.classList.contains('hidden')) {
          e.preventDefault();
          nextBtn.click();
        }
      } else if (e.key.toLowerCase() === 'a' || e.key.toLowerCase() === 's') {
        const audioBtn = document.getElementById('quizAudioBtn');
        if (audioBtn) {
          e.preventDefault();
          audioBtn.click();
        }
      }
    });

    // Dừng âm thanh gọn gàng khi người học rời trang hoặc chuyển tab ẩn
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') stopAllAudio();
    });
    window.addEventListener('pagehide', stopAllAudio);
  }

  // Khởi động sớm danh sách giọng đọc trên trình duyệt
  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
    } catch (e) {}
  }

  // Gắn các hàm toàn cục thay thế hệ thống âm thanh cũ
  global.showToast = showToast;
  global.stopAllAudio = stopAllAudio;
  global.setBtnAudioState = setBtnAudioState;
  global.playKoreanAudio = playKoreanAudio;
  global.preloadNearbyCards = preloadNearbyCards;
  global.toggleVoiceEngine = toggleVoiceEngine;
  global.toggleSpeed = toggleSpeed;
  global.toggleAutoPlay = toggleAutoPlay;
  global.SEOUL_AUDIO = {
    cleanKoreanForSpeech,
    splitTextIntoChunks,
    getKoreanVoices,
    applySavedPrefsToState,
    syncToolbarUIFromState
  };

  window.addEventListener('DOMContentLoaded', installUxEnhancements);
})(window);
