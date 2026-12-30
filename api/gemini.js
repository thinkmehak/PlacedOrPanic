/**
 * PlacedOrPanic - Vercel Serverless Function: /api/gemini
 * Keeps your Gemini API key safely on the server (never exposed to the browser).
 * Uses gemini-3.5-flash-lite (or GEMINI_MODEL env var) with strict JSON Structured Outputs.
 *
 * Environment variable expected (in .env locally or Vercel Project Settings):
 *   GEMINI_API_KEY   (preferred)
 *   TEST_GEMINI_KEY  (supported fallback matching your current .env)
 */

const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const ALLOWED_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);
const ALLOWED_COUNTS = new Set([5, 10]);

// Lightweight in-memory cooldown per client IP (helps prevent accidental spam on free tier)
const recentRequests = new Map();
const IP_COOLDOWN_MS = 10 * 1000;

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function sanitizeTopic(rawTopic) {
  if (typeof rawTopic !== 'string') return '';
  return rawTopic
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>`]/g, '')
    .trim()
    .slice(0, 60);
}

function buildResponseSchema() {
  return {
    type: 'OBJECT',
    properties: {
      quizTitle: {
        type: 'STRING',
        description: 'Short catchy placement quiz title (max 45 chars).'
      },
      questions: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            question: {
              type: 'STRING',
              description: 'Clear, unambiguous placement exam MCQ question.'
            },
            codeSnippet: {
              type: 'STRING',
              description: 'Optional short code snippet if relevant, otherwise empty string.'
            },
            options: {
              type: 'ARRAY',
              items: { type: 'STRING' },
              description: 'Exactly 4 distinct short answer options without letter prefixes like A).'
            },
            correctIndex: {
              type: 'INTEGER',
              description: '0-based index (0, 1, 2, or 3) of the single correct option.'
            },
            explanation: {
              type: 'STRING',
              description: 'Concise 1-2 sentence placement note explaining why the correct option is right.'
            }
          },
          required: ['question', 'options', 'correctIndex', 'explanation']
        }
      }
    },
    required: ['quizTitle', 'questions']
  };
}

function validateGeneratedQuestions(parsed, expectedCount) {
  if (!parsed || !Array.isArray(parsed.questions)) return [];

  const valid = [];
  for (const item of parsed.questions) {
    if (!item || typeof item.question !== 'string' || !item.question.trim()) continue;
    if (!Array.isArray(item.options) || item.options.length !== 4) continue;
    if (item.options.some(opt => typeof opt !== 'string' || !opt.trim())) continue;

    const correctIndex = Number(item.correctIndex);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) continue;

    valid.push({
      question: item.question.trim(),
      codeSnippet: typeof item.codeSnippet === 'string' && item.codeSnippet.trim()
        ? item.codeSnippet.trim()
        : null,
      options: item.options.map(opt => opt.trim()),
      correctIndex,
      explanation: typeof item.explanation === 'string' && item.explanation.trim()
        ? item.explanation.trim()
        : 'Review the core concept behind this question.'
    });

    if (valid.length >= expectedCount) break;
  }

  return valid;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: 'Method not allowed. Send a POST request.',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.TEST_GEMINI_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: 'Server API key is missing. Add GEMINI_API_KEY (or TEST_GEMINI_KEY) in Vercel Environment Variables.',
      code: 'MISSING_API_KEY'
    });
  }

  // Basic per-IP cooldown check
  const clientIp = getClientIp(req);
  const now = Date.now();
  const lastTime = recentRequests.get(clientIp) || 0;
  if (now - lastTime < IP_COOLDOWN_MS) {
    const waitSeconds = Math.ceil((IP_COOLDOWN_MS - (now - lastTime)) / 1000);
    return res.status(429).json({
      error: `Please wait ${waitSeconds}s before generating another AI quiz.`,
      code: 'COOLDOWN',
      retryAfterSeconds: waitSeconds
    });
  }

  // Parse body safely (Vercel usually parses JSON automatically, fallback for raw string)
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON request body.', code: 'BAD_JSON' });
    }
  }

  const topic = sanitizeTopic(body?.topic);
  const difficulty = String(body?.difficulty || 'medium').toLowerCase();
  const count = Number(body?.count || 5);

  if (topic.length < 2) {
    return res.status(400).json({
      error: 'Please choose or enter a topic (at least 2 characters).',
      code: 'INVALID_TOPIC'
    });
  }
  if (!ALLOWED_DIFFICULTIES.has(difficulty)) {
    return res.status(400).json({
      error: 'Difficulty must be easy, medium, or hard.',
      code: 'INVALID_DIFFICULTY'
    });
  }
  if (!ALLOWED_COUNTS.has(count)) {
    return res.status(400).json({
      error: 'Question count must be 5 or 10.',
      code: 'INVALID_COUNT'
    });
  }

  // Reserve cooldown slot before outbound call
  recentRequests.set(clientIp, now);
  if (recentRequests.size > 500) {
    for (const [ip, ts] of recentRequests.entries()) {
      if (now - ts > IP_COOLDOWN_MS * 2) recentRequests.delete(ip);
    }
  }

  const prompt = [
    `Generate exactly ${count} multiple-choice questions for a campus placement screening test.`,
    `Topic: "${topic}".`,
    `Difficulty: ${difficulty}.`,
    'Rules:',
    '- Each question must have exactly 4 distinct options (do NOT prefix options with A., B., C., D.).',
    '- Exactly one option must be unambiguously correct.',
    '- Include a short codeSnippet only when the question actually analyzes code; otherwise set codeSnippet to "".',
    '- Keep explanations concise (1-2 sentences) and exam-focused.',
    '- Avoid trick typos or duplicate questions.'
  ].join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const geminiResponse = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: count === 10 ? 3200 : 1800,
          responseMimeType: 'application/json',
          responseSchema: buildResponseSchema()
        }
      }),
      signal: controller.signal
    });

    if (geminiResponse.status === 429) {
      return res.status(429).json({
        error: 'Gemini Free Tier rate limit reached. Please wait a minute and try again.',
        code: 'RATE_LIMIT',
        retryAfterSeconds: 60
      });
    }

    if (!geminiResponse.ok) {
      const errText = await geminiResponse.text().catch(() => '');
      console.error('Gemini API error:', geminiResponse.status, errText.slice(0, 300));
      return res.status(502).json({
        error: 'Gemini could not generate questions right now. Please try again shortly.',
        code: 'UPSTREAM_ERROR'
      });
    }

    const data = await geminiResponse.json();
    const rawJsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawJsonText) {
      return res.status(502).json({
        error: 'Gemini returned an empty response. Try a clearer placement topic.',
        code: 'EMPTY_RESPONSE'
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawJsonText);
    } catch {
      return res.status(502).json({
        error: 'Gemini returned unexpected formatting. Please retry.',
        code: 'PARSE_ERROR'
      });
    }

    const questions = validateGeneratedQuestions(parsed, count);
    if (questions.length < 3) {
      return res.status(502).json({
        error: 'Not enough valid questions were generated. Please retry.',
        code: 'INSUFFICIENT_QUESTIONS'
      });
    }

    return res.status(200).json({
      model: GEMINI_MODEL,
      topic,
      difficulty,
      quizTitle: typeof parsed.quizTitle === 'string' && parsed.quizTitle.trim()
        ? parsed.quizTitle.trim().slice(0, 50)
        : `${topic} (${difficulty.charAt(0).toUpperCase() + difficulty.slice(1)})`,
      questions
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(504).json({
        error: 'Request timed out while waiting for Gemini. Try 5 questions for a faster response.',
        code: 'TIMEOUT'
      });
    }
    console.error('Handler error:', err);
    return res.status(500).json({
      error: 'Unexpected server error while generating quiz.',
      code: 'SERVER_ERROR'
    });
  } finally {
    clearTimeout(timeout);
  }
};
