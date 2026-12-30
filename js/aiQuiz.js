/**
 * PlacedOrPanic - AI Fresh Quiz Generator Manager
 * Calls our secure Vercel endpoint (/api/gemini) powered by gemini-2.5-flash-lite.
 * Features:
 *   - Preset placement topics + optional custom topic input
 *   - Smart localStorage caching (0 API calls when reusing a saved quiz)
 *   - Client-side cooldown + daily soft quota guard for Free Tier protection
 *   - Friendly fallback to cached or built-in quizzes if quota/network fails
 */

const AIQuizManager = (() => {
  const CACHE_KEY = 'placed_or_panic_ai_quizzes_v1';
  const USAGE_KEY = 'placed_or_panic_ai_usage_v1';
  const API_URL = '/api/gemini';
  const MAX_SAVED_QUIZZES = 12;
  const DAILY_SOFT_LIMIT = 15;
  const CLIENT_COOLDOWN_MS = 12 * 1000;

  const PRESET_TOPICS = [
    { label: 'DSA', topic: 'Data Structures and Algorithms', icon: '🌳', fallbackId: 'c_programming' },
    { label: 'DBMS / SQL', topic: 'DBMS and SQL Queries', icon: '🗄️', fallbackId: 'computer_fundamentals' },
    { label: 'OOPs', topic: 'Object-Oriented Programming', icon: '🧩', fallbackId: 'c_programming' },
    { label: 'Python', topic: 'Python for Placements', icon: '🐍', fallbackId: 'c_programming' },
    { label: 'General Aptitude', topic: 'General Aptitude', icon: '🧮', fallbackId: 'aptitude' },
    { label: 'Basic C', topic: 'Basic C Programming', icon: '💻', fallbackId: 'c_programming' }
  ];

  let state = {
    selectedPreset: PRESET_TOPICS[0].topic,
    customTopic: '',
    difficulty: 'medium',
    count: 5,
    isGenerating: false,
    lastCallTs: 0
  };

  function getTodayKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function getUsage() {
    try {
      const raw = localStorage.getItem(USAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      const today = getTodayKey();
      if (!parsed || parsed.date !== today) {
        return { date: today, count: 0 };
      }
      return parsed;
    } catch {
      return { date: getTodayKey(), count: 0 };
    }
  }

  function incrementUsage() {
    const usage = getUsage();
    usage.count += 1;
    try {
      localStorage.setItem(USAGE_KEY, JSON.stringify(usage));
    } catch {}
    return usage;
  }

  function getSavedQuizzes() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveQuizzesList(list) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(list.slice(0, MAX_SAVED_QUIZZES)));
    } catch (e) {
      console.warn('Could not cache AI quizzes:', e);
    }
  }

  function makeCacheKey(topic, difficulty, count) {
    return `${topic.trim().toLowerCase()}|${difficulty}|${count}`;
  }

  function findCachedQuiz(topic, difficulty, count) {
    const key = makeCacheKey(topic, difficulty, count);
    return getSavedQuizzes().find(item => item.cacheKey === key) || null;
  }

  function registerQuizInMemory(quizRecord) {
    if (!quizRecord || typeof QUIZ_TOPICS === 'undefined') return null;
    QUIZ_TOPICS[quizRecord.id] = {
      id: quizRecord.id,
      name: `✨ ${quizRecord.quizTitle}`,
      icon: quizRecord.icon || '✨',
      description: `AI-generated ${quizRecord.difficulty} placement drill on ${quizRecord.topic}.`,
      durationMinutes: quizRecord.durationMinutes,
      passingScore: 70,
      accentColor: '#6366f1',
      isAI: true,
      questions: quizRecord.questions.map((q, idx) => ({
        id: `${quizRecord.id}-q${idx + 1}`,
        question: q.question,
        codeSnippet: q.codeSnippet || null,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation
      }))
    };
    return quizRecord.id;
  }

  function hydrateSavedQuizzes() {
    getSavedQuizzes().forEach(record => registerQuizInMemory(record));
  }

  function getActiveTopic() {
    const custom = state.customTopic.trim();
    return custom.length > 0 ? custom : state.selectedPreset;
  }

  function getFallbackTopicId(topic) {
    const lower = topic.toLowerCase();
    const match = PRESET_TOPICS.find(p => lower.includes(p.label.toLowerCase()) || lower.includes(p.topic.toLowerCase()));
    if (match) return match.fallbackId;
    if (lower.includes('web') || lower.includes('html') || lower.includes('css') || lower.includes('js')) {
      return 'web_basics';
    }
    if (lower.includes('os') || lower.includes('network') || lower.includes('dbms') || lower.includes('sql')) {
      return 'computer_fundamentals';
    }
    if (lower.includes('aptitude') || lower.includes('math') || lower.includes('reason')) {
      return 'aptitude';
    }
    return 'c_programming';
  }

  function getIconForTopic(topic) {
    const lower = topic.toLowerCase();
    const match = PRESET_TOPICS.find(p => lower === p.topic.toLowerCase() || lower.includes(p.label.toLowerCase()));
    return match ? match.icon : '✨';
  }

  function escapeText(str) {
    const div = document.createElement('div');
    div.textContent = String(str ?? '');
    return div.innerHTML;
  }

  function updateQuotaLabel() {
    const quotaEl = document.getElementById('ai-quota-label');
    if (!quotaEl) return;
    const usage = getUsage();
    const left = Math.max(0, DAILY_SOFT_LIMIT - usage.count);
    quotaEl.textContent = `Free-Tier Guard: ${left} / ${DAILY_SOFT_LIMIT} left today`;
  }

  function updateCacheNotice() {
    const noticeEl = document.getElementById('ai-cache-notice');
    const generateBtn = document.getElementById('btn-ai-generate');
    if (!noticeEl || !generateBtn) return;

    const topic = getActiveTopic();
    const cached = topic.length >= 2 ? findCachedQuiz(topic, state.difficulty, state.count) : null;

    if (cached && !state.isGenerating) {
      noticeEl.classList.add('active');
      noticeEl.innerHTML = `
        <span>💾 Saved copy found! Launch instantly (0 quota).</span>
        <button type="button" class="clay-pill" id="btn-ai-use-cached" style="cursor: pointer; font-weight: 800;">
          Launch Saved ⚡
        </button>
      `;
      const btn = document.getElementById('btn-ai-use-cached');
      if (btn) {
        btn.addEventListener('click', () => {
          soundEngine.playClick();
          launchSavedQuiz(cached.id);
        });
      }
      generateBtn.textContent = '✨ Generate Fresh Set';
    } else {
      noticeEl.classList.remove('active');
      noticeEl.innerHTML = '';
      if (!state.isGenerating) {
        generateBtn.textContent = `✨ Generate ${state.count} Questions`;
      }
    }
  }

  function showStatus(type, htmlContent) {
    const statusBox = document.getElementById('ai-status-box');
    if (!statusBox) return;
    if (!type) {
      statusBox.className = 'ai-status-box';
      statusBox.innerHTML = '';
      return;
    }
    statusBox.className = `ai-status-box active ${type}`;
    statusBox.innerHTML = htmlContent;
  }

  function openModal() {
    const modal = document.getElementById('ai-quiz-modal');
    if (!modal) return;
    showStatus(null, '');
    updateQuotaLabel();
    updateCacheNotice();
    modal.classList.add('active');
  }

  function closeModal() {
    const modal = document.getElementById('ai-quiz-modal');
    if (!modal || state.isGenerating) return;
    modal.classList.remove('active');
  }

  function launchSavedQuiz(quizId) {
    const modal = document.getElementById('ai-quiz-modal');
    if (modal) modal.classList.remove('active');
    if (typeof handleTopicCardClick === 'function') {
      handleTopicCardClick(quizId);
    }
  }

  function renderSavedQuizzes() {
    const section = document.getElementById('ai-saved-section');
    const grid = document.getElementById('ai-saved-grid');
    if (!section || !grid) return;

    const saved = getSavedQuizzes();
    if (saved.length === 0) {
      section.style.display = 'none';
      grid.innerHTML = '';
      return;
    }

    section.style.display = 'block';
    grid.innerHTML = '';

    saved.forEach(item => {
      registerQuizInMemory(item);
      const card = document.createElement('div');
      card.className = 'ai-saved-item';
      card.innerHTML = `
        <div class="ai-saved-item-top">
          <div class="ai-saved-title">${escapeText(item.icon || '✨')} ${escapeText(item.quizTitle)}</div>
          <button type="button" class="ai-saved-delete" title="Remove cached quiz" aria-label="Remove quiz">✕</button>
        </div>
        <div class="ai-saved-meta">
          <span class="clay-pill">${escapeText(item.difficulty.toUpperCase())}</span>
          <span class="clay-pill">🎯 ${item.questions.length} MCQs</span>
          <span class="clay-pill">⏱️ ${item.durationMinutes}m</span>
        </div>
      `;

      card.addEventListener('click', (e) => {
        if (e.target.closest('.ai-saved-delete')) return;
        soundEngine.playClick();
        launchSavedQuiz(item.id);
      });

      const delBtn = card.querySelector('.ai-saved-delete');
      if (delBtn) {
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          soundEngine.playClick();
          deleteSavedQuiz(item.id);
        });
      }

      grid.appendChild(card);
    });
  }

  function deleteSavedQuiz(quizId) {
    const filtered = getSavedQuizzes().filter(item => item.id !== quizId);
    saveQuizzesList(filtered);
    if (typeof QUIZ_TOPICS !== 'undefined') delete QUIZ_TOPICS[quizId];
    renderSavedQuizzes();
    updateCacheNotice();
  }

  function buildFallbackHtml(message, topic) {
    const cachedList = getSavedQuizzes();
    const fallbackTopicId = getFallbackTopicId(topic);
    const fallbackName = (typeof QUIZ_TOPICS !== 'undefined' && QUIZ_TOPICS[fallbackTopicId])
      ? QUIZ_TOPICS[fallbackTopicId].name
      : 'Core Practice Quiz';

    const cachedSame = cachedList.find(q => q.topic.toLowerCase() === topic.toLowerCase());
    return `
      <div><strong>${escapeText(message)}</strong></div>
      <div class="ai-fallback-row">
        ${cachedSame ? `<button type="button" class="clay-pill" id="btn-ai-fallback-cached" style="cursor:pointer;font-weight:800;">Use Cached "${escapeText(cachedSame.quizTitle)}"</button>` : ''}
        <button type="button" class="clay-pill" id="btn-ai-fallback-builtin" style="cursor:pointer;font-weight:800;">Practice ${escapeText(fallbackName)} Instead ➔</button>
      </div>
    `;
  }

  function wireFallbackButtons(topic) {
    const cachedBtn = document.getElementById('btn-ai-fallback-cached');
    if (cachedBtn) {
      cachedBtn.addEventListener('click', () => {
        const match = getSavedQuizzes().find(q => q.topic.toLowerCase() === topic.toLowerCase());
        if (match) launchSavedQuiz(match.id);
      });
    }
    const builtinBtn = document.getElementById('btn-ai-fallback-builtin');
    if (builtinBtn) {
      builtinBtn.addEventListener('click', () => {
        const fallbackId = getFallbackTopicId(topic);
        const modal = document.getElementById('ai-quiz-modal');
        if (modal) modal.classList.remove('active');
        if (typeof handleTopicCardClick === 'function') {
          handleTopicCardClick(fallbackId);
        }
      });
    }
  }

  async function handleGenerate() {
    if (state.isGenerating) return;

    const topic = getActiveTopic();
    if (topic.length < 2) {
      soundEngine.playPanicBuzzer();
      showStatus('error', '⚠️ Please select a preset topic or type at least 2 characters.');
      return;
    }

    const usage = getUsage();
    if (usage.count >= DAILY_SOFT_LIMIT) {
      soundEngine.playPanicBuzzer();
      showStatus('error', buildFallbackHtml('Daily free-tier guard reached (15/15). Reuse a saved AI quiz or a built-in module until tomorrow!', topic));
      wireFallbackButtons(topic);
      return;
    }

    const elapsed = Date.now() - state.lastCallTs;
    if (elapsed < CLIENT_COOLDOWN_MS) {
      const waitSec = Math.ceil((CLIENT_COOLDOWN_MS - elapsed) / 1000);
      showStatus('error', `⏳ Easy there! Please wait ${waitSec}s before making another free-tier API call.`);
      return;
    }

    const generateBtn = document.getElementById('btn-ai-generate');
    state.isGenerating = true;
    state.lastCallTs = Date.now();
    if (generateBtn) {
      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating...';
    }

    showStatus('loading', `
      <span class="ai-spinner"></span>
      <span>Asking Gemini (Flash-Lite) for ${state.count} ${escapeText(state.difficulty)} MCQs on "${escapeText(topic)}"...</span>
    `);

    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic,
          difficulty: state.difficulty,
          count: state.count
        })
      });

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('LOCAL_STATIC');
      }

      const data = await response.json();
      if (!response.ok) {
        const err = new Error(data.error || 'Could not generate AI quiz.');
        err.code = data.code;
        throw err;
      }

      incrementUsage();
      updateQuotaLabel();

      const quizId = `ai_${Date.now()}`;
      const record = {
        id: quizId,
        cacheKey: makeCacheKey(topic, state.difficulty, state.count),
        topic,
        difficulty: state.difficulty,
        quizTitle: data.quizTitle || `${topic} Drill`,
        icon: getIconForTopic(topic),
        durationMinutes: data.questions.length >= 10 ? 10 : 5,
        createdAt: Date.now(),
        questions: data.questions
      };

      const existing = getSavedQuizzes().filter(item => item.cacheKey !== record.cacheKey);
      saveQuizzesList([record, ...existing]);
      registerQuizInMemory(record);
      renderSavedQuizzes();

      soundEngine.playVictory();
      state.isGenerating = false;
      if (generateBtn) generateBtn.disabled = false;
      launchSavedQuiz(quizId);
    } catch (err) {
      soundEngine.playPanicBuzzer();
      let friendlyMsg = err.message || 'Could not reach Gemini right now.';
      if (err.message === 'LOCAL_STATIC' || err.name === 'TypeError') {
        friendlyMsg = 'API route /api/gemini is not running here. Run with "npx vercel dev" locally or deploy to Vercel to activate Gemini!';
      }
      showStatus('error', buildFallbackHtml(friendlyMsg, topic));
      wireFallbackButtons(topic);
    } finally {
      state.isGenerating = false;
      if (generateBtn) {
        generateBtn.disabled = false;
        generateBtn.textContent = `✨ Generate ${state.count} Questions`;
      }
      updateCacheNotice();
    }
  }

  function createGeneratorCard() {
    const card = document.createElement('div');
    card.className = 'topic-card clay-card ai-generator-card';
    card.id = 'card-ai-generator';
    card.innerHTML = `
      <span class="ai-card-badge">Gemini AI</span>
      <div>
        <div class="topic-icon-wrap skeuo-bezel" style="box-shadow: 0 4px 12px rgba(99, 102, 241, 0.28);">
          <span>✨</span>
        </div>
        <h3>AI Quiz Generator</h3>
        <p>Generate fresh DSA, SQL, OOPs, Python, or custom placement MCQs in 1 single API call — cached locally for free-tier efficiency.</p>
      </div>
      <div class="topic-meta">
        <div class="topic-meta-tags">
          <span class="clay-pill">⚡ 5 / 10 MCQs</span>
          <span class="clay-pill">💾 Cached</span>
        </div>
        <button type="button" class="clay-btn ai-generator-btn" style="padding: 0.5rem 1.1rem; font-size: 0.85rem;">
          Create Quiz ✨
        </button>
      </div>
    `;
    card.addEventListener('click', () => {
      soundEngine.playClick();
      openModal();
    });
    return card;
  }

  function init() {
    hydrateSavedQuizzes();

    const chipsContainer = document.getElementById('ai-preset-chips');
    const customInput = document.getElementById('ai-custom-topic');
    const generateBtn = document.getElementById('btn-ai-generate');
    const closeBtn = document.getElementById('btn-close-ai-modal');
    const cancelBtn = document.getElementById('btn-cancel-ai-modal');
    const clearCacheBtn = document.getElementById('btn-ai-clear-cache');
    const modal = document.getElementById('ai-quiz-modal');

    if (chipsContainer) {
      chipsContainer.innerHTML = '';
      PRESET_TOPICS.forEach((preset, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ai-chip ${idx === 0 ? 'active' : ''}`;
        btn.textContent = `${preset.icon} ${preset.label}`;
        btn.addEventListener('click', () => {
          soundEngine.playClick();
          chipsContainer.querySelectorAll('.ai-chip').forEach(c => c.classList.remove('active'));
          btn.classList.add('active');
          state.selectedPreset = preset.topic;
          state.customTopic = '';
          if (customInput) customInput.value = '';
          updateCacheNotice();
        });
        chipsContainer.appendChild(btn);
      });
    }

    if (customInput) {
      customInput.addEventListener('input', () => {
        state.customTopic = customInput.value;
        if (chipsContainer && customInput.value.trim().length > 0) {
          chipsContainer.querySelectorAll('.ai-chip').forEach(c => c.classList.remove('active'));
        }
        updateCacheNotice();
      });
    }

    document.querySelectorAll('[data-ai-difficulty]').forEach(btn => {
      btn.addEventListener('click', () => {
        soundEngine.playClick();
        document.querySelectorAll('[data-ai-difficulty]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.difficulty = btn.getAttribute('data-ai-difficulty');
        updateCacheNotice();
      });
    });

    document.querySelectorAll('[data-ai-count]').forEach(btn => {
      btn.addEventListener('click', () => {
        soundEngine.playClick();
        document.querySelectorAll('[data-ai-count]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.count = Number(btn.getAttribute('data-ai-count')) || 5;
        updateCacheNotice();
      });
    });

    if (generateBtn) generateBtn.addEventListener('click', handleGenerate);
    if (closeBtn) closeBtn.addEventListener('click', () => { soundEngine.playClick(); closeModal(); });
    if (cancelBtn) cancelBtn.addEventListener('click', () => { soundEngine.playClick(); closeModal(); });
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
    }
    if (clearCacheBtn) {
      clearCacheBtn.addEventListener('click', () => {
        soundEngine.playClick();
        getSavedQuizzes().forEach(q => {
          if (typeof QUIZ_TOPICS !== 'undefined') delete QUIZ_TOPICS[q.id];
        });
        saveQuizzesList([]);
        renderSavedQuizzes();
        updateCacheNotice();
      });
    }

    renderSavedQuizzes();
    updateQuotaLabel();
  }

  return {
    init,
    openModal,
    createGeneratorCard,
    renderSavedQuizzes,
    escapeText
  };
})();
