// ============================================================
// Queue System — BullMQ + Redis
// ============================================================
// Separação: API → Queue → Workers
// Cada fila tem retry, backoff, concurrency control.
// ============================================================

// Nota: BullMQ requer Redis. Para ambiente sem Redis,
// usamos um fallback in-memory (desenvolvimento apenas).

const USE_REDIS = process.env.REDIS_URL;

let Queue, Worker, QueueEvents;

if (USE_REDIS) {
  const bullmq = await import('bullmq');
  Queue = bullmq.Queue;
  Worker = bullmq.Worker;
  QueueEvents = bullmq.QueueEvents;
}

// ═══════════════════════════════════════════
// Queues
// ═══════════════════════════════════════════

const QUEUE_CONFIG = USE_REDIS ? {
  connection: { url: process.env.REDIS_URL },
  defaultJobOptions: {
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
  },
} : {};

// Fila de IA (intent, entity, response, embeddings)
export const aiQueue = USE_REDIS
  ? new Queue('ai-processing', QUEUE_CONFIG)
  : createInMemoryQueue('ai-processing');

// Fila de XML sync
export const xmlQueue = USE_REDIS
  ? new Queue('xml-sync', QUEUE_CONFIG)
  : createInMemoryQueue('xml-sync');

// Fila de notificações (WhatsApp, email, follow-up)
export const notificationQueue = USE_REDIS
  ? new Queue('notifications', QUEUE_CONFIG)
  : createInMemoryQueue('notifications');

// Fila de embeddings
export const embeddingQueue = USE_REDIS
  ? new Queue('embeddings', {
      ...QUEUE_CONFIG,
      defaultJobOptions: {
        ...QUEUE_CONFIG.defaultJobOptions,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
      },
    })
  : createInMemoryQueue('embeddings');

// Fila de analytics
export const analyticsQueue = USE_REDIS
  ? new Queue('analytics', QUEUE_CONFIG)
  : createInMemoryQueue('analytics');

// ═══════════════════════════════════════════
// Job Producers (API chama isso)
// ═══════════════════════════════════════════

export async function enqueueChat(tenantId, leadId, mensagem, historico) {
  return aiQueue.add('process-chat', {
    tenantId, leadId, mensagem, historico,
  }, {
    priority: 1,
    delay: 0,
  });
}

export async function enqueueEmbedding(tenantId, imovelId, texto) {
  return embeddingQueue.add('generate-embedding', {
    tenantId, imovelId, texto,
  }, {
    priority: 3,
  });
}

export async function enqueueEmbeddingBatch(tenantId, imoveis) {
  return embeddingQueue.add('batch-embeddings', {
    tenantId, imoveis,
  }, {
    priority: 5,
  });
}

export async function enqueueXmlSync(tenantId, xmlContent, fonte) {
  return xmlQueue.add('sync-xml', {
    tenantId, xmlContent, fonte,
  }, {
    priority: 4,
  });
}

export async function enqueueNotification(tenantId, tipo, dados) {
  return notificationQueue.add('send-notification', {
    tenantId, tipo, dados,
  }, {
    priority: 2,
    delay: dados.delay || 0,
  });
}

export async function enqueueFollowUp(tenantId, leadId, template, agendadoPara) {
  const delay = Math.max(0, new Date(agendadoPara).getTime() - Date.now());
  return notificationQueue.add('follow-up', {
    tenantId, leadId, template,
  }, {
    priority: 6,
    delay,
  });
}

export async function enqueueAnalytics(tenantId, evento, dados) {
  return analyticsQueue.add('track-event', {
    tenantId, evento, dados,
  }, {
    priority: 7,
  });
}

// ═══════════════════════════════════════════
// In-Memory Queue (fallback para dev)
// ═══════════════════════════════════════════
function createInMemoryQueue(name) {
  const handlers = new Map();
  const jobs = [];

  return {
    name,
    add: async (jobName, data, opts = {}) => {
      const job = {
        id: `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: jobName,
        data,
        opts,
        timestamp: Date.now(),
        attemptsMade: 0,
      };
      jobs.push(job);

      // Processar imediatamente em dev
      const handler = handlers.get(jobName);
      if (handler) {
        setTimeout(async () => {
          try {
            await handler(job);
          } catch (err) {
            console.error(`[${name}] Job ${jobName} failed:`, err.message);
          }
        }, opts.delay || 0);
      }

      return job;
    },
    process: (jobName, handler) => {
      handlers.set(jobName, handler);
    },
    getJobCounts: async () => ({
      waiting: jobs.length,
      active: 0,
      completed: 0,
      failed: 0,
    }),
    close: async () => {},
  };
}

// ═══════════════════════════════════════════
// Queue Health
// ═══════════════════════════════════════════
export async function getQueueStats() {
  const [ai, xml, notif, embed, analytics] = await Promise.all([
    aiQueue.getJobCounts(),
    xmlQueue.getJobCounts(),
    notificationQueue.getJobCounts(),
    embeddingQueue.getJobCounts(),
    analyticsQueue.getJobCounts(),
  ]);

  return {
    redis: !!USE_REDIS,
    queues: {
      'ai-processing': ai,
      'xml-sync': xml,
      notifications: notif,
      embeddings: embed,
      analytics: analytics,
    },
  };
}
