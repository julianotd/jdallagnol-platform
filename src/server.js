// ============================================================
// J.Dall'Agnol Platform — Enterprise Server
// ============================================================
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { authMiddleware, optionalAuth, requireRole, rateLimit, sanitizeInput, resolveTenant, handleLGPDDelete } from './middleware/security.js';
import { chatRouter } from './routes/chat-v2.js';
import { imoveisRouter } from './routes/imoveis.js';
import { leadsRouter } from './routes/leads.js';
import { agendamentoRouter } from './routes/agendamento.js';
import { syncXml, gerarEmbeddings } from './services/xml-import.js';
import { getDashboard, getCorretorMetrics, createLogger } from './services/analytics.js';
import { redistribuirLevesParados } from './services/broker.js';
import { sign as jwtSign } from './middleware/security.js';
import { supabase } from './lib/supabase.js';

const app = express();
const PORT = process.env.PORT || 3001;
const log = createLogger({ service: 'server' });

// ═══════════════════════════════════════════
// Global Middleware
// ═══════════════════════════════════════════
app.use(cors({
  origin: process.env.CORS_ORIGIN?.split(',') || '*',
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID'],
}));
app.use(express.json({ limit: '10mb' }));
app.use(sanitizeInput);
app.use(resolveTenant);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    if (req.path !== '/api/health') {
      log.info('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms,
        tenant: req.tenantId,
      });
    }
  });
  next();
});

// Global rate limit
app.use(rateLimit({ windowMs: 60000, max: 120 }));

// ═══════════════════════════════════════════
// Public Routes
// ═══════════════════════════════════════════

// Health
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '2.0.0',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// Auth (login)
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, senha } = req.body;
    // TODO: hash senha com bcrypt
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('id, tenant_id, nome, email, papel, senha_hash')
      .eq('email', email)
      .eq('ativo', true)
      .single();

    if (!usuario || usuario.senha_hash !== senha) {
      return res.status(401).json({ error: 'Credenciais inválidas' });
    }

    const token = jwtSign({
      user_id: usuario.id,
      tenant_id: usuario.tenant_id,
      nome: usuario.nome,
      email: usuario.email,
      papel: usuario.papel,
    });

    await supabase
      .from('usuarios')
      .update({ last_login: new Date().toISOString() })
      .eq('id', usuario.id);

    res.json({
      token,
      usuario: {
        id: usuario.id,
        nome: usuario.nome,
        email: usuario.email,
        papel: usuario.papel,
        tenant_id: usuario.tenant_id,
      },
    });
  } catch (err) {
    log.error('Login error', { error: err.message });
    res.status(500).json({ error: 'Erro ao fazer login' });
  }
});

// ═══════════════════════════════════════════
// Protected Routes (JWT required)
// ═══════════════════════════════════════════
app.use('/api/chat', optionalAuth, chatRouter);
app.use('/api/imoveis', optionalAuth, imoveisRouter);
app.use('/api/leads', authMiddleware, leadsRouter);
app.use('/api/agendamento', authMiddleware, agendamentoRouter);

// ═══════════════════════════════════════════
// Admin Routes
// ═══════════════════════════════════════════

// Dashboard
app.get('/api/admin/dashboard', authMiddleware, requireRole('admin', 'gerente'), async (req, res) => {
  try {
    const periodo = parseInt(req.query.periodo) || 30;
    const dashboard = await getDashboard(req.tenantId, periodo);
    res.json(dashboard);
  } catch (err) {
    log.error('Dashboard error', { error: err.message });
    res.status(500).json({ error: 'Erro ao gerar dashboard' });
  }
});

// Corretores metrics
app.get('/api/admin/corretores', authMiddleware, requireRole('admin', 'gerente'), async (req, res) => {
  try {
    const metrics = await getCorretorMetrics(req.tenantId);
    res.json({ corretores: metrics });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar métricas' });
  }
});

// XML Sync
app.post('/api/admin/xml-sync', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const { xml_content, fonte } = req.body;
    if (!xml_content) return res.status(400).json({ error: 'XML content obrigatório' });

    const resultado = await syncXml(req.tenantId, xml_content, fonte || 'manual');
    res.json(resultado);
  } catch (err) {
    log.error('XML sync error', { error: err.message });
    res.status(500).json({ error: 'Erro ao sincronizar XML' });
  }
});

// Generate embeddings
app.post('/api/admin/embeddings', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const resultado = await gerarEmbeddings(req.tenantId);
    res.json(resultado);
  } catch (err) {
    log.error('Embedding error', { error: err.message });
    res.status(500).json({ error: 'Erro ao gerar embeddings' });
  }
});

// LGPD - Direito ao esquecimento
app.delete('/api/lgpd/lead/:lead_id', authMiddleware, handleLGPDDelete);

// ═══════════════════════════════════════════
// Workers (background)
// ═══════════════════════════════════════════

// Redistribuição de leads parados (a cada 30min)
setInterval(() => {
  redistribuirLevesParados().catch(err =>
    log.error('Erro na redistribuição', { error: err.message })
  );
}, 30 * 60 * 1000);

// Refresh analytics (a cada 5min)
setInterval(async () => {
  try {
    await supabase.rpc('refresh_analytics');
  } catch (err) {
    // Silencioso — view pode não existir ainda
  }
}, 5 * 60 * 1000);

// ═══════════════════════════════════════════
// Error Handler
// ═══════════════════════════════════════════
app.use((err, req, res, next) => {
  log.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Erro interno do servidor' });
});

// ═══════════════════════════════════════════
// Start
// ═══════════════════════════════════════════
app.listen(PORT, () => {
  log.info(`🏠 J.Dall'Agnol Platform v2.0 rodando na porta ${PORT}`);
  log.info(`📊 Dashboard: http://localhost:${PORT}/api/admin/dashboard`);
  log.info(`🤖 Chat API: http://localhost:${PORT}/api/chat`);
});
