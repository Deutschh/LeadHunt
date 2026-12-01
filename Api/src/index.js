require("dotenv").config();
const express = require("express");
const http = require("http");
const { OpenAI } = require("openai");
const db = require("./database/db");
const leadsRoutes = require("./routes/leads");
const briefingRoutes = require("./routes/briefingRoutes");
const publicBriefingRoutes = require("./routes/publicBriefingRoutes");
const {
  createServiceOpportunitiesRouter,
} = require("./routes/serviceOpportunities");
const {
  createCommercialProfileRouter,
} = require("./routes/commercialProfileRoutes");
const { createAuthRouter } = require("./routes/authRoutes");
const {
  createAccountRouter,
  setAccountNoStore,
} = require("./routes/accountRoutes");
const { loadAuthConfig } = require("./config/authConfig");
const { loadServerConfig } = require("./config/serverConfig");
const { createAuthRateLimits } = require("./middleware/authRateLimits");
const { createCorsPolicy } = require("./middleware/corsPolicy");
const jsonParseErrorHandler = require("./middleware/jsonParseErrorHandler");
const { createAuthCryptoService } = require("./services/authCryptoService");
const { createAuthService } = require("./services/authService");
const { createAccessTokenService } = require("./services/accessTokenService");
const { createAuthSessionService } = require("./services/authSessionService");
const { createAccountService } = require("./services/accountService");
const {
  createAccountPasswordService,
} = require("./services/accountPasswordService");
const {
  createPasswordRecoveryService,
} = require("./services/passwordRecoveryService");
const {
  createAuthIdentityService,
} = require("./services/authIdentityService");
const {
  createRequireAuthenticatedContext,
} = require("./middleware/requireAuthenticatedContext");
const {
  createRequireOperationalAccess,
} = require("./middleware/requireOperationalAccess");
const { createRequireAdmin } = require("./middleware/requireAdmin");
const {
  createRefreshCookieService,
} = require("./services/refreshCookieService");
const {
  createConfiguredEmailProvider,
} = require("./services/email/resendEmailProvider");
const {
  createVerificationEmailService,
} = require("./services/email/verificationEmailService");
const {
  createPasswordResetEmailService,
} = require("./services/email/passwordResetEmailService");
const { createSystemRouter } = require("./routes/systemRoutes");
const {
  createAdminRouter,
  setAdminNoStore,
} = require("./routes/adminRoutes");
const {
  createAdminWorkspaceRepository,
} = require("./repositories/adminWorkspaceRepository");
const {
  createAdminWorkspaceStatusRepository,
} = require("./repositories/adminWorkspaceStatusRepository");
const {
  createAdminWorkspaceMaxProfilesRepository,
} = require("./repositories/adminWorkspaceMaxProfilesRepository");
const {
  createAdminWorkspaceReleaseChannelRepository,
} = require("./repositories/adminWorkspaceReleaseChannelRepository");
const {
  createAdminWorkspaceService,
} = require("./services/adminWorkspaceService");
const {
  createAdminWorkspaceStatusService,
} = require("./services/adminWorkspaceStatusService");
const {
  createAdminWorkspaceMaxProfilesService,
} = require("./services/adminWorkspaceMaxProfilesService");
const {
  createAdminWorkspaceReleaseChannelService,
} = require("./services/adminWorkspaceReleaseChannelService");
const {
  createOperationalWebRouter,
  setOperationalResourceNoStore,
} = require("./routes/operationalWebRoutes");
const {
  createCommercialProfileRepository,
} = require("./repositories/commercialProfileRepository");
const {
  createCommercialProfileService,
} = require("./services/commercialProfileService");
const {
  createServiceCatalogRouter,
} = require("./routes/serviceCatalogRoutes");
const {
  createServiceCatalogRepository,
} = require("./repositories/serviceCatalogRepository");
const {
  createServiceCatalogService,
} = require("./services/serviceCatalogService");
const {
  createNicheStrategyRouter,
} = require("./routes/nicheStrategyRoutes");
const {
  createNicheStrategyRepository,
} = require("./repositories/nicheStrategyRepository");
const {
  createNicheStrategyService,
} = require("./services/nicheStrategyService");
const {
  createLeadMessageRepository,
} = require("./repositories/leadMessageRepository");
const {
  createCommercialAiContextService,
} = require("./services/commercialAiContextService");
const { createAiService } = require("./services/aiService");
const {
  createNegotiationGuideService,
} = require("./services/negotiationGuideService");
const {
  createLeadMessageRouter,
} = require("./routes/leadMessageRoutes");
const { createJobService } = require('./services/jobService');
const { createRuntimeRepository } = require('./repositories/runtimeRepository');
const { attachRuntimeSocketServer } = require('./socket/runtimeSocketServer');
const { createJobWebRouter, createAgentJobRouter, createAgentRuntimeRouter, createAgentBodyParser } = require('./routes/jobRoutes');
const { createRequireDeviceContext } = require('./middleware/requireDeviceContext');

const app = express();
const PORT = process.env.PORT || 3001;
const serverConfig = loadServerConfig(process.env);
const authConfig = loadAuthConfig(process.env);

app.set("trust proxy", serverConfig.trustProxyHops);

// --- Middlewares ---
app.use(
  ["/api/commercial-profile", "/api/services", "/api/leads/niches"],
  setOperationalResourceNoStore,
);
app.use("/api/admin", setAdminNoStore);
app.use("/api/account", setAccountNoStore);
const corsPolicy = createCorsPolicy(serverConfig.corsAllowedOrigins);
app.use(corsPolicy.enforceOrigin);
app.use(corsPolicy.middleware);
app.use('/api/agent', createAgentBodyParser());
app.use(express.json());
app.use(jsonParseErrorHandler);

const emailProvider = createConfiguredEmailProvider({
  enabled: authConfig.emailProviderConfigured,
  apiKey: authConfig.resendApiKey,
  from: authConfig.emailFrom,
});
const verificationEmailService = createVerificationEmailService({
  provider: authConfig.devEmailBypassEnabled
    ? { sendEmail: async () => {} }
    : emailProvider,
});
const passwordResetEmailService = createPasswordResetEmailService({
  provider: emailProvider,
  passwordResetUrl: authConfig.passwordResetUrl,
});
const authCryptoService = createAuthCryptoService(authConfig);
const authService = createAuthService({
  db,
  cryptoService: authCryptoService,
  emailService: verificationEmailService,
  config: authConfig,
});
const accessTokenService = createAccessTokenService(authConfig);
const authSessionService = createAuthSessionService({
  db,
  cryptoService: authCryptoService,
  accessTokenService,
  config: authConfig,
});
const passwordRecoveryService = createPasswordRecoveryService({
  db,
  cryptoService: authCryptoService,
  emailService: passwordResetEmailService,
  config: authConfig,
});
const authIdentityService = createAuthIdentityService({ db });
const requireAuthenticatedContext = createRequireAuthenticatedContext({
  accessTokenService,
  identityService: authIdentityService,
});
const requireOperationalAccess = createRequireOperationalAccess();
const accountService = createAccountService({ db });
const accountPasswordService = createAccountPasswordService({
  db,
  cryptoService: authCryptoService,
});
const authRateLimits = createAuthRateLimits(authConfig);
const accountRouter = createAccountRouter({
  service: accountService,
  passwordService: accountPasswordService,
  rateLimits: authRateLimits,
});
const requireAdmin = createRequireAdmin({ db });
const adminWorkspaceRepository = createAdminWorkspaceRepository({ db });
const adminWorkspaceService = createAdminWorkspaceService({
  repository: adminWorkspaceRepository,
});
const adminWorkspaceStatusRepository = createAdminWorkspaceStatusRepository({
  db,
});
const adminWorkspaceStatusService = createAdminWorkspaceStatusService({
  repository: adminWorkspaceStatusRepository,
});
const adminWorkspaceMaxProfilesRepository =
  createAdminWorkspaceMaxProfilesRepository({ db });
const adminWorkspaceMaxProfilesService = createAdminWorkspaceMaxProfilesService({
  repository: adminWorkspaceMaxProfilesRepository,
});
const adminWorkspaceReleaseChannelRepository =
  createAdminWorkspaceReleaseChannelRepository({ db });
const adminWorkspaceReleaseChannelService =
  createAdminWorkspaceReleaseChannelService({
    repository: adminWorkspaceReleaseChannelRepository,
  });
const adminRouter = createAdminRouter({
  workspaceService: adminWorkspaceService,
  workspaceStatusService: adminWorkspaceStatusService,
  workspaceMaxProfilesService: adminWorkspaceMaxProfilesService,
  workspaceReleaseChannelService: adminWorkspaceReleaseChannelService,
});
const commercialProfileRepository = createCommercialProfileRepository({ db });
const commercialProfileService = createCommercialProfileService({
  repository: commercialProfileRepository,
});
const commercialProfileRouter = createCommercialProfileRouter({
  service: commercialProfileService,
});
const serviceCatalogRepository = createServiceCatalogRepository({ db });
const serviceCatalogService = createServiceCatalogService({
  repository: serviceCatalogRepository,
});
const serviceCatalogRouter = createServiceCatalogRouter({
  service: serviceCatalogService,
});
const nicheStrategyRepository = createNicheStrategyRepository({ db });
const nicheStrategyService = createNicheStrategyService({
  repository: nicheStrategyRepository,
});
const nicheStrategyRouter = createNicheStrategyRouter({
  service: nicheStrategyService,
});
const leadMessageRepository = createLeadMessageRepository({ db });
const commercialAiContextService = createCommercialAiContextService({
  commercialProfileService,
  serviceCatalogService,
  nicheStrategyService,
});
const openAiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const aiService = createAiService({
  client: openAiClient,
  model: process.env.OPENAI_MESSAGE_MODEL || "gpt-4o-mini",
});
const leadMessageRouter = createLeadMessageRouter({
  repository: leadMessageRepository,
  commercialAiContextService,
  aiService,
});
const negotiationGuideService = createNegotiationGuideService({
  client: openAiClient,
  model: process.env.OPENAI_GUIDE_MODEL || "gpt-4o-mini",
});
const serviceOpportunitiesRouter = createServiceOpportunitiesRouter({
  db,
  negotiationGuideService,
  commercialProfileService,
  nicheStrategyService,
});
const refreshCookieService = createRefreshCookieService(authConfig);
const authRouter = createAuthRouter({
  service: authService,
  sessionService: authSessionService,
  passwordRecoveryService,
  cookieService: refreshCookieService,
  requireAuthenticatedContext,
  config: authConfig,
  rateLimits: authRateLimits,
});

const server = http.createServer(app);
const runtimeRepository = createRuntimeRepository({ db });
const runtimeSocket = attachRuntimeSocketServer({
  httpServer: server,
  runtime: runtimeRepository,
  accessTokenService,
  identityService: authIdentityService,
  corsOrigins: serverConfig.corsAllowedOrigins,
});
const jobService = createJobService({
  db,
  authorizeConsumer: runtimeRepository.authorizeConsumer,
  onEvent: runtimeSocket.notify,
});
let recoveringJobs = false;
const jobRecoveryTimer = setInterval(async () => {
  if (recoveringJobs || !await runtimeSocket.ready) return;
  recoveringJobs = true;
  try { await jobService.recover(); }
  catch { console.error('JOB_RECOVERY_UNAVAILABLE'); }
  finally { recoveringJobs = false; }
}, 5000);
jobRecoveryTimer.unref();
server.once('close', () => clearInterval(jobRecoveryTimer));

// --- Lógica de Ambiente ---
if (process.env.NODE_ENV === "production") {
  console.log("☁️  LeadHunt API: Modo PRODUÇÃO");
  console.log(
    "⚠️  Atenção: Motor e Scraper desativados nesta instância (Rode o local worker)",
  );
} else {
  console.log("🛠️  LeadHunt API: Modo DESENVOLVIMENTO");
  // startAutomation(); // Descomente para rodar automação junto com a API localmente
}

// --- Rotas públicas sem contexto de workspace ---
app.use("/api/public/briefings", publicBriefingRoutes);
app.use("/api/auth", authRouter);

app.use("/api/account", requireAuthenticatedContext, accountRouter);

app.use('/api/jobs', createJobWebRouter({
  service: jobService,
  requireAuthenticatedContext,
  requireOperationalAccess,
}));
app.use('/api/agent/jobs', createAgentJobRouter({
  service: jobService,
  authenticate: createRequireDeviceContext({ runtime: runtimeRepository }),
}));
app.use('/api/agent', createAgentRuntimeRouter({
  service: jobService,
  authenticate: createRequireDeviceContext({ runtime: runtimeRepository }),
}));

// --- Rotas administrativas autenticadas e autorizadas no servidor ---
app.use(
  "/api/admin",
  requireAuthenticatedContext,
  requireAdmin,
  adminRouter,
);

// --- Rotas web operacionais autenticadas ---
app.use(
  "/api",
  createOperationalWebRouter({
    requireAuthenticatedContext,
    requireOperationalAccess,
    leadsRouter: leadsRoutes,
    briefingRouter: briefingRoutes,
    serviceOpportunitiesRouter,
    commercialProfileRouter,
    serviceCatalogRouter,
    nicheStrategyRouter,
    leadMessageRouter,
  }),
);
app.use(createSystemRouter());

// --- Inicialização ---
server.listen(PORT, () => {
  console.log(`✅ Servidor rodando na porta ${PORT}`);
});
