// ============================================================
// Security Middleware — JWT, Rate Limit, Validation
// ============================================================
import crypto from 'crypto';

// ═══════════════════════════════════════════
// JWT (simples, sem dependência externa)
// ═══════════════════════════════════════════
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES = 24 * 60 * 60 * 1000; // 24h

function base64url(data) {
  return Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function sign(payload) {
  const header = base64url({ alg: 'HS256', typ: 'JWT' });
  const body = base64url({ ...payload, iat: Date.now(), exp: Date.now() + JWT_EXPIRES });
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${signature}`;
}

function verify(token) {
  const [header, body, signature] = token.split('.');
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  if (signature !== expected) throw new Error('Invalid signature');

  const payload = JSON.parse(Buffer.from(body, 'base64').toString());
  if (payload.exp < Date.now()) throw new Error('Token expired');
  return payload;
}

export { sign as jwtSign, verify as jwtVerify };

// JWT Auth Middleware
export function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token não fornecido' });
  }

  try {
    const payload = verify(authHeader.slice(7));
    req.user = payload;
    req.tenantId = payload.tenant_id;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token inválido ou expirado' });
  }
}

// Optional auth (para endpoints públicos que se beneficiam de contexto)
export function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = verify(authHeader.slice(7));
      req.user = payload;
      req.tenantId = payload.tenant_id;
    } catch { /* ignore */ }
  }
  next();
}

// RBAC
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Não autenticado' });
    if (!roles.includes(req.user.papel)) {
      return res.status(403).json({ error: 'Permissão insuficiente' });
    }
    next();
  };
}

// ═══════════════════════════════════════════
// Rate Limiting (in-memory, usar Redis em produção)
// ═══════════════════════════════════════════
const rateLimitStore = new Map();

export function rateLimit({ windowMs = 60000, max = 60, keyGenerator } = {}) {
  return (req, res, next) => {
    const key = keyGenerator
      ? keyGenerator(req)
      : req.ip || req.headers['x-forwarded-for'] || 'unknown';

    const now = Date.now();
    const windowStart = now - windowMs;

    // Limpar entradas antigas
    if (rateLimitStore.size > 10000) {
      for (const [k, v] of rateLimitStore) {
        if (v.resetAt < now) rateLimitStore.delete(k);
      }
    }

    let record = rateLimitStore.get(key);
    if (!record || record.resetAt < now) {
      record = { count: 0, resetAt: now + windowMs };
      rateLimitStore.set(key, record);
    }

    record.count++;

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, max - record.count));
    res.setHeader('X-RateLimit-Reset', record.resetAt);

    if (record.count > max) {
      return res.status(429).json({
        error: 'Muitas requisições. Tente novamente em instantes.',
        retryAfter: Math.ceil((record.resetAt - now) / 1000),
      });
    }

    next();
  };
}

// Rate limit específico para chat (por tenant)
export function chatRateLimit(req, res, next) {
  const tenantId = req.tenantId || req.body?.tenant_id || 'anonymous';
  return rateLimit({
    windowMs: 60000,
    max: 30,  // 30 mensagens por minuto por tenant
    keyGenerator: () => `chat:${tenantId}`,
  })(req, res, next);
}

// ═══════════════════════════════════════════
// Input Sanitization
// ═══════════════════════════════════════════
export function sanitizeInput(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    sanitizeObject(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    sanitizeObject(req.query);
  }
  next();
}

function sanitizeObject(obj) {
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'string') {
      // Remove scripts e caracteres perigosos
      obj[key] = obj[key]
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/on\w+="[^"]*"/gi, '')
        .replace(/on\w+='[^']*'/gi, '')
        .trim();
    } else if (typeof obj[key] === 'object' && obj[key] !== null) {
      sanitizeObject(obj[key]);
    }
  }
}

// ═══════════════════════════════════════════
// Zod-like Validation (sem dependência)
// ═══════════════════════════════════════════
export function validate(schema) {
  return (req, res, next) => {
    const errors = [];
    for (const [field, rules] of Object.entries(schema)) {
      const value = req.body[field];

      if (rules.required && (value === undefined || value === null || value === '')) {
        errors.push(`${field} é obrigatório`);
        continue;
      }

      if (value === undefined || value === null) continue;

      if (rules.type === 'string' && typeof value !== 'string') {
        errors.push(`${field} deve ser texto`);
      }
      if (rules.type === 'number' && (typeof value !== 'number' || isNaN(value))) {
        errors.push(`${field} deve ser número`);
      }
      if (rules.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        errors.push(`${field} deve ser um email válido`);
      }
      if (rules.type === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
        errors.push(`${field} deve ser um UUID válido`);
      }
      if (rules.minLength && typeof value === 'string' && value.length < rules.minLength) {
        errors.push(`${field} deve ter pelo menos ${rules.minLength} caracteres`);
      }
      if (rules.maxLength && typeof value === 'string' && value.length > rules.maxLength) {
        errors.push(`${field} deve ter no máximo ${rules.maxLength} caracteres`);
      }
      if (rules.enum && !rules.enum.includes(value)) {
        errors.push(`${field} deve ser um de: ${rules.enum.join(', ')}`);
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({ error: 'Dados inválidos', detalhes: errors });
    }

    next();
  };
}

// ═══════════════════════════════════════════
// LGPD Compliance
// ═══════════════════════════════════════════
export function lgpdConsent(req, res, next) {
  // Verificar se o consentimento foi dado
  if (req.body.consentimento === true) {
    req.body.consentimento_em = new Date().toISOString();
    // Retenção padrão: 2 anos
    req.body.retencao_ate = new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000).toISOString();
  }
  next();
}

// Endpoint para direito ao esquecimento
export async function handleLGPDDelete(req, res) {
  const { lead_id } = req.params;
  const { supabase } = await import('../lib/supabase.js');

  try {
    // Anonimizar em vez de deletar (preserva analytics)
    await supabase
      .from('leads')
      .update({
        nome: '[ANONIMIZADO]',
        email: null,
        telefone: null,
        whatsapp: null,
        cpf: null,
        anonimizado: true,
        preferencias: {},
      })
      .eq('id', lead_id)
      .eq('tenant_id', req.tenantId);

    // Deletar conversas
    await supabase
      .from('conversas')
      .delete()
      .eq('lead_id', lead_id);

    res.json({ message: 'Dados anonimizados com sucesso' });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao processar solicitação LGPD' });
  }
}

// ═══════════════════════════════════════════
// Tenant Resolution
// ═══════════════════════════════════════════
export function resolveTenant(req, res, next) {
  // Prioridade: JWT > header > query > slug no host
  req.tenantId = req.user?.tenant_id
    || req.headers['x-tenant-id']
    || req.query.tenant_id
    || null;

  next();
}
