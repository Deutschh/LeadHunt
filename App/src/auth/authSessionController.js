import {
  AuthHttpError,
  AuthProtocolError,
} from "./authHttpClient.js";

const VALID_ROLES = new Set(["owner", "member"]);
const VALID_ACCOUNT_STATUSES = new Set([
  "pending",
  "active",
  "suspended",
]);
const VALID_RELEASE_CHANNELS = new Set([
  "internal",
  "canary",
  "beta",
  "stable",
]);
const OPERATIONAL_ACCOUNT_STATE_CODES = new Set([
  "ACCOUNT_PENDING",
  "ACCOUNT_SUSPENDED",
  "ACCOUNT_INACTIVE",
]);

const INITIAL_STATE = Object.freeze({
  status: "bootstrapping",
  sessionVersion: 0,
  user: null,
  membership: null,
  workspace: null,
  session: null,
  error: null,
  loginPending: false,
});

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function isId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}
function identityKey(identity) {
  if (!identity.user || !identity.membership || !identity.workspace || !identity.session) return null;
  return JSON.stringify([identity.user.id,identity.membership.userId,identity.membership.workspaceId,identity.membership.role,identity.workspace.id,identity.session.id,identity.session.authVersion]);
}

function protocolError(code) {
  return new AuthProtocolError(code);
}

export function normalizeSessionResponse(payload) {
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !isNonEmptyString(payload.accessToken) ||
    payload.tokenType !== "Bearer" ||
    !Number.isInteger(payload.expiresIn) ||
    payload.expiresIn <= 0
  ) {
    throw protocolError("INVALID_SESSION_RESPONSE");
  }

  return Object.freeze({ accessToken: payload.accessToken });
}

export function normalizeMeResponse(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw protocolError("INVALID_ME_RESPONSE");
  }

  const { user, membership, workspace, session } = payload;
  if (
    !user ||
    typeof user !== "object" ||
    Array.isArray(user) ||
    !isId(user.id) ||
    !isNonEmptyString(user.name) ||
    !isNonEmptyString(user.email) ||
    !membership ||
    typeof membership !== "object" ||
    Array.isArray(membership) ||
    !isId(membership.userId) ||
    !isId(membership.workspaceId) ||
    membership.userId !== user.id ||
    !VALID_ROLES.has(membership.role) ||
    !workspace ||
    typeof workspace !== "object" ||
    Array.isArray(workspace) ||
    !isId(workspace.id) ||
    membership.workspaceId !== workspace.id ||
    !session ||
    typeof session.id !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(session.id) ||
    !Number.isInteger(session.authVersion) || session.authVersion < 0 ||
    !isNonEmptyString(workspace.name) ||
    !VALID_ACCOUNT_STATUSES.has(workspace.accountStatus) ||
    typeof workspace.isActive !== "boolean" ||
    !isNonEmptyString(workspace.timezone) ||
    !VALID_RELEASE_CHANNELS.has(workspace.releaseChannel) ||
    !Number.isInteger(workspace.minProfiles) ||
    workspace.minProfiles <= 0 ||
    !Number.isInteger(workspace.maxProfiles) ||
    workspace.maxProfiles <= 0 ||
    workspace.minProfiles > workspace.maxProfiles
  ) {
    throw protocolError("INVALID_ME_RESPONSE");
  }

  return Object.freeze({
    user: Object.freeze({ id:user.id, name: user.name, email: user.email }),
    membership: Object.freeze({ userId:membership.userId, workspaceId:membership.workspaceId, role: membership.role }),
    session: Object.freeze({ id:session.id, authVersion:session.authVersion }),
    workspace: Object.freeze({
      id:workspace.id,
      name: workspace.name,
      accountStatus: workspace.accountStatus,
      isActive: workspace.isActive,
      timezone: workspace.timezone,
      releaseChannel: workspace.releaseChannel,
      minProfiles: workspace.minProfiles,
      maxProfiles: workspace.maxProfiles,
    }),
  });
}

function publicError(error) {
  if (error instanceof AuthHttpError) {
    return Object.freeze({
      code: error.code,
      message: error.message,
      retryable: error.retryable === true,
      ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    });
  }

  return Object.freeze({
    code: "INTERNAL_AUTH_ERROR",
    message: "Não foi possível carregar a sessão.",
    retryable: true,
  });
}

function invalidLocalSession() {
  return new AuthHttpError({
    status: 401,
    code: "INVALID_SESSION",
    message: "Sessão inválida ou expirada.",
  });
}

function staleOperation() {
  return new AuthHttpError({
    code: "STALE_AUTH_OPERATION",
    message: "A operação pertence a uma sessão anterior.",
  });
}

export function createAuthSessionController({ client }) {
  if (!client) {
    throw new TypeError("client é obrigatório.");
  }

  let active = false;
  let authEpoch = 0;
  let tokenRevision = 0;
  let sessionVersion = 0;
  let accessToken = null;
  let state = INITIAL_STATE;
  let refreshFlight = null;
  let bootstrapFlight = null;
  let accountStateFlight = null;
  let cookieMutationTail = Promise.resolve();
  const listeners = new Set();
  const ownedAbortControllers = new Set();

  function getSnapshot() {
    return state;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function emit() {
    for (const listener of listeners) {
      listener();
    }
  }

  function isCurrent(epoch, revision) {
    return (
      active &&
      authEpoch === epoch &&
      (revision === undefined || tokenRevision === revision)
    );
  }

  function publish(nextState, epoch) {
    if (!isCurrent(epoch)) {
      return false;
    }

    state = Object.freeze({ loginPending:false, ...nextState, sessionVersion });
    emit();
    return true;
  }

  function advanceSessionVersion() {
    sessionVersion += 1;
  }

  function setAccessToken(token) {
    accessToken = token;
    tokenRevision += 1;
    return tokenRevision;
  }

  function clearAccessToken() {
    if (accessToken !== null) {
      accessToken = null;
      tokenRevision += 1;
    }
  }

  function abortOwnedRequests() {
    for (const abortController of ownedAbortControllers) {
      abortController.abort();
    }
    ownedAbortControllers.clear();
  }

  async function ownedRequest(operation, externalSignal) {
    const abortController = new AbortController();
    ownedAbortControllers.add(abortController);

    const abortFromExternal = () => abortController.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        abortController.abort();
      } else {
        externalSignal.addEventListener("abort", abortFromExternal, {
          once: true,
        });
      }
    }

    try {
      return await operation(abortController.signal);
    } finally {
      ownedAbortControllers.delete(abortController);
      externalSignal?.removeEventListener("abort", abortFromExternal);
    }
  }

  function enqueueCookieMutation(epoch, operation) {
    const runIfCurrent = () => {
      if (!isCurrent(epoch)) {
        throw staleOperation();
      }

      return operation();
    };
    const queued = cookieMutationTail.then(runIfCurrent, runIfCurrent);
    cookieMutationTail = queued.catch(() => undefined);
    return queued;
  }

  function publishAnonymous(
    epoch,
    error = null,
    { invalidateSession = true } = {},
  ) {
    if (invalidateSession) advanceSessionVersion();
    clearAccessToken();
    return publish(
      {
        status: "anonymous",
        user: null,
        membership: null,
        workspace: null,
        session: null,
        error,
      },
      epoch,
    );
  }

  function publishUnavailable(epoch, error) {
    const previousIdentity = {
      user: state.user,
      membership: state.membership,
      workspace: state.workspace,
      session: state.session,
    };
    clearAccessToken();
    return publish(
      {
        status: "unavailable",
        ...previousIdentity,
        error: publicError(error),
      },
      epoch,
    );
  }

  function handleAuthFailure(error, epoch, { anonymousOn401 = true } = {}) {
    if (!isCurrent(epoch)) {
      return;
    }

    if (error instanceof AuthHttpError && error.status === 401) {
      if (anonymousOn401) {
        publishAnonymous(epoch);
      }
      return;
    }

    publishUnavailable(epoch, error);
  }

  async function refreshAccessToken(epoch) {
    if (!isCurrent(epoch)) {
      throw staleOperation();
    }

    if (refreshFlight?.epoch === epoch) {
      return refreshFlight.promise;
    }

    const promise = enqueueCookieMutation(epoch, () =>
      ownedRequest((signal) => client.refresh({ signal })),
    )
      .then(async (payload) => {
        if (!isCurrent(epoch)) {
          throw staleOperation();
        }

        const session = normalizeSessionResponse(payload);
        const previousKey = identityKey(state);
        let identity;
        if (previousKey !== null) {
          identity = normalizeMeResponse(await ownedRequest(signal => client.me(session.accessToken,{signal})));
          if (!isCurrent(epoch)) throw staleOperation();
          if (identityKey(identity) !== previousKey) {
            replaceIdentity(epoch,identity,session.accessToken);
            return Object.freeze({revision:tokenRevision,identity,sessionChanged:true});
          }
        }
        const revision = setAccessToken(session.accessToken);
        if (identity) publish({status:'authenticated',...identity,error:null},epoch);
        return Object.freeze({ revision, ...(identity ? {identity} : {}) });
      })
      .catch((error) => {
        if (isCurrent(epoch)) {
          handleAuthFailure(error, epoch);
        }
        throw error;
      })
      .finally(() => {
        if (refreshFlight?.promise === promise) {
          refreshFlight = null;
        }
      });

    refreshFlight = { epoch, promise };
    return promise;
  }

  async function loadIdentity(epoch, revision, { anonymousOn401 = true, interactive = false } = {}) {
    if (!isCurrent(epoch, revision) || accessToken === null) {
      return { stale: true };
    }

    const tokenAtStart = accessToken;
    try {
      const payload = await ownedRequest((signal) =>
        client.me(tokenAtStart, { signal }),
      );

      if (!isCurrent(epoch, revision)) {
        return { stale: true };
      }

      const identity = normalizeMeResponse(payload);
      if (identityKey(state) !== null && identityKey(state) !== identityKey(identity)) {
        replaceIdentity(epoch,identity,tokenAtStart);
        return {stale:true,sessionChanged:true};
      }
      publish(
        {
          status: "authenticated",
          ...identity,
          error: null,
        },
        epoch,
      );
      return { identity };
    } catch (error) {
      if (!isCurrent(epoch, revision)) {
        return { stale: true };
      }

      if(interactive)publishAnonymous(epoch,publicError(error),{invalidateSession:false});
      else handleAuthFailure(error, epoch, { anonymousOn401 });
      return { error };
    }
  }

  async function runBootstrap(epoch) {
    try {
      const refreshed = await refreshAccessToken(epoch);
      if (!isCurrent(epoch, refreshed.revision)) {
        return;
      }
      if (!refreshed.identity) await loadIdentity(epoch, refreshed.revision);
    } catch {
      // refreshAccessToken already publishes the sanitized final state.
    }
  }

  function reconcileOperationalAccountState(epoch) {
    if (!isCurrent(epoch) || accessToken === null) {
      return Promise.reject(staleOperation());
    }

    if (accountStateFlight?.epoch === epoch) {
      return accountStateFlight.promise;
    }

    const promise = (async () => {
      let revision = tokenRevision;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const loaded = await loadIdentity(epoch, revision);
        if (loaded.error) {
          throw loaded.error;
        }
        if (!loaded.stale) {
          return loaded.identity || null;
        }
        if (!isCurrent(epoch) || accessToken === null) {
          throw staleOperation();
        }
        if (tokenRevision === revision) {
          throw staleOperation();
        }
        revision = tokenRevision;
      }

      throw staleOperation();
    })().finally(() => {
      if (accountStateFlight?.promise === promise) {
        accountStateFlight = null;
      }
    });

    accountStateFlight = { epoch, promise };
    return promise;
  }

  async function handleOperationalAccountStateError(error, epoch) {
    if (
      !(error instanceof AuthHttpError) ||
      error.status !== 403 ||
      !OPERATIONAL_ACCOUNT_STATE_CODES.has(error.code) ||
      !isCurrent(epoch)
    ) {
      return false;
    }

    try {
      await reconcileOperationalAccountState(epoch);
    } catch {
      // loadIdentity já publicou o estado Auth sanitizado quando aplicável.
    }
    if (!isCurrent(epoch)) {
      throw staleOperation();
    }
    return true;
  }

  function beginGeneration({ preserveIdentity = false, bootstrap = true } = {}) {
    abortOwnedRequests();
    authEpoch += 1;
    clearAccessToken();
    refreshFlight = null;
    bootstrapFlight = null;
    accountStateFlight = null;

    const epoch = authEpoch;
    publish(
      {
        status: bootstrap ? "bootstrapping" : "anonymous",
        loginPending: !bootstrap,
        user: preserveIdentity ? state.user : null,
        membership: preserveIdentity ? state.membership : null,
        workspace: preserveIdentity ? state.workspace : null,
        session: preserveIdentity ? state.session : null,
        error: null,
      },
      epoch,
    );
    return epoch;
  }

  function replaceIdentity(epoch, identity, token) {
    if (!isCurrent(epoch)) throw staleOperation();
    abortOwnedRequests();
    authEpoch += 1;
    advanceSessionVersion();
    refreshFlight = null; bootstrapFlight = null; accountStateFlight = null;
    setAccessToken(token);
    publish({status:'authenticated',...identity,error:null},authEpoch);
  }

  function start() {
    if (active) {
      return bootstrapFlight?.promise || Promise.resolve();
    }

    active = true;
    advanceSessionVersion();
    const epoch = beginGeneration();
    const promise = runBootstrap(epoch).finally(() => {
      if (bootstrapFlight?.promise === promise) {
        bootstrapFlight = null;
      }
    });
    bootstrapFlight = { epoch, promise };
    return promise;
  }

  function retryBootstrap() {
    if (!active) {
      return Promise.reject(staleOperation());
    }

    advanceSessionVersion();
    const epoch = beginGeneration({ preserveIdentity: true });
    const promise = runBootstrap(epoch).finally(() => {
      if (bootstrapFlight?.promise === promise) {
        bootstrapFlight = null;
      }
    });
    bootstrapFlight = { epoch, promise };
    return promise;
  }

  async function login(email, password) {
    if (!active) {
      throw staleOperation();
    }

    advanceSessionVersion();
    const epoch = beginGeneration({bootstrap:false});
    try {
      const payload = await enqueueCookieMutation(epoch, () =>
        ownedRequest((signal) =>
          client.login({ email, password }, { signal }),
        ),
      );
      if (!isCurrent(epoch)) {
        throw staleOperation();
      }

      const session = normalizeSessionResponse(payload);
      const revision = setAccessToken(session.accessToken);
      const loaded = await loadIdentity(epoch, revision, {interactive:true});
      if (loaded.error) {
        throw loaded.error;
      }
      return loaded.identity || null;
    } catch (error) {
      if (isCurrent(epoch)) {
        publishAnonymous(epoch,publicError(error),{invalidateSession:false});
      }
      throw error;
    }
  }

  async function logout() {
    if (!active) {
      return;
    }

    abortOwnedRequests();
    authEpoch += 1;
    advanceSessionVersion();
    const epoch = authEpoch;
    refreshFlight = null;
    bootstrapFlight = null;
    accountStateFlight = null;
    publishAnonymous(epoch, null, { invalidateSession: false });

    return enqueueCookieMutation(epoch, () =>
      ownedRequest((signal) => client.logout({ signal })),
    );
  }

  async function reloadMe() {
    if (!active || accessToken === null) {
      throw invalidLocalSession();
    }

    const epoch = authEpoch;
    const expectedSessionVersion = sessionVersion;
    let revision = tokenRevision;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const loaded = await loadIdentity(epoch, revision, {
        anonymousOn401: attempt > 0,
      });

      if (!loaded.stale && !loaded.error) {
        return loaded.identity || null;
      }

      if (loaded.error) {
        if (
          !(loaded.error instanceof AuthHttpError) ||
          loaded.error.status !== 401
        ) {
          throw loaded.error;
        }
        if (attempt === 1) {
          throw loaded.error;
        }

        const refreshed = await refreshAccessToken(epoch);
        if (
          !isCurrent(epoch, refreshed.revision) ||
          sessionVersion !== expectedSessionVersion
        ) {
          throw staleOperation();
        }
        revision = refreshed.revision;
        continue;
      }

      if (
        !isCurrent(epoch) ||
        accessToken === null ||
        sessionVersion !== expectedSessionVersion ||
        tokenRevision === revision
      ) {
        throw staleOperation();
      }
      revision = tokenRevision;
    }

    throw staleOperation();
  }

  async function apiRequest(path, options = {}) {
    if (!active || state.status !== "authenticated" || accessToken === null) {
      throw invalidLocalSession();
    }

    const epoch = authEpoch;
    const expectedSessionVersion = sessionVersion;
    const expectedIdentity = identityKey(state);
    let revision = tokenRevision;
    let requestToken = accessToken;

    const assertOperationCurrent = () => {
      if (!isCurrent(epoch) || sessionVersion !== expectedSessionVersion || identityKey(state) !== expectedIdentity) throw staleOperation();
    };

    const perform = () => {
      assertOperationCurrent();
      return ownedRequest(
        (signal) =>
          client.request(path, {
            ...options,
            accessToken: requestToken,
            signal,
          }),
        options.signal,
      );
    };

    try {
      const result = await perform();
      assertOperationCurrent();
      return result;
    } catch (error) {
      assertOperationCurrent();
      if (await handleOperationalAccountStateError(error, epoch)) {
        throw error;
      }

      if (
        !(error instanceof AuthHttpError) ||
        error.status !== 401 ||
        !isCurrent(epoch)
      ) {
        throw error;
      }

      if (tokenRevision === revision) {
        const refreshed = await refreshAccessToken(epoch);
        revision = refreshed.revision;
      } else {
        revision = tokenRevision;
      }

      if (!isCurrent(epoch, revision) || accessToken === null) {
        throw staleOperation();
      }
      assertOperationCurrent();
      requestToken = accessToken;

      try {
        const result = await perform();
        assertOperationCurrent();
        return result;
      } catch (retryError) {
        assertOperationCurrent();
        if (await handleOperationalAccountStateError(retryError, epoch)) {
          throw retryError;
        }
        if (
          retryError instanceof AuthHttpError &&
          retryError.status === 401 &&
          isCurrent(epoch, revision)
        ) {
          publishAnonymous(epoch);
        }
        throw retryError;
      }
    }
  }

  function dispose() {
    if (!active) {
      return;
    }

    active = false;
    authEpoch += 1;
    advanceSessionVersion();
    abortOwnedRequests();
    clearAccessToken();
    refreshFlight = null;
    bootstrapFlight = null;
    accountStateFlight = null;
  }

  return Object.freeze({
    apiRequest,
    dispose,
    getSnapshot,
    login,
    logout,
    reloadMe,
    retryBootstrap,
    start,
    subscribe,
  });
}
