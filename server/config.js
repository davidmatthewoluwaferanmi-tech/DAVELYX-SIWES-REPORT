// Server configuration from environment variables. Secrets are ONLY read here, on the server.
export function loadConfig(env = process.env) {
  const origins = String(env.APP_ORIGINS || 'http://localhost:8787').split(',').map((s) => s.trim()).filter(Boolean);
  const config = {
    databaseUrl: env.DATABASE_URL || '',
    codeSecret: env.CODE_HMAC_SECRET || '',
    supabaseUrl: (env.SUPABASE_URL || '').replace(/\/$/, ''),
    supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
    supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    storageBucket: env.SIWES_STORAGE_BUCKET || 'siwes-private',
    openaiApiKey: env.OPENAI_API_KEY || '',
    openaiModel: env.OPENAI_MODEL || '',
    // Generation is OFF unless explicitly enabled, so no paid call can happen by accident.
    generationEnabled: env.SIWES_GENERATION_ENABLED === 'true',
    // Offline drafter (no AI, no cost): only honoured without DATABASE_URL, i.e. on a local machine.
    offlineGeneration: env.SIWES_OFFLINE_GENERATION === 'true' && !env.DATABASE_URL,
    // Prices (USD per 1M tokens) for the cost estimate shown to the administrator.
    aiPrices: { inputPerM: Number(env.OPENAI_INPUT_USD_PER_M || 0), outputPerM: Number(env.OPENAI_OUTPUT_USD_PER_M || 0) },
    allowedOrigins: origins,
    trustProxy: env.TRUST_PROXY === 'true',
    requireAdminMfa: env.ADMIN_REQUIRE_MFA !== 'false',
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : !origins.every((o) => o.startsWith('http://localhost')),
    retentionDays: Number(env.SIWES_RETENTION_DAYS || 30),
  };
  return config;
}

export function assertCodeSecret(config) {
  if (!config.codeSecret || config.codeSecret.length < 32) {
    throw new Error('CODE_HMAC_SECRET must be set to a random value of at least 32 characters.');
  }
}
