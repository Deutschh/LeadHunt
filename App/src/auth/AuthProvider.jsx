import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { createAuthHttpClient } from "./authHttpClient.js";
import { createAuthSessionController } from "./authSessionController.js";
import { createRegistrationAttemptStore } from './registrationAttemptStore.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [registrationAttempts]=useState(createRegistrationAttemptStore);
  const [controller] = useState(() =>
    createAuthSessionController({ client: createAuthHttpClient() }),
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    void controller.start();
    return () => controller.dispose();
  }, [controller]);

  const value = useMemo(
    () => ({
      ...snapshot,
      apiRequest: controller.apiRequest,
      login: controller.login,
      logout: controller.logout,
      reloadMe: controller.reloadMe,
      retryBootstrap: controller.retryBootstrap,
      rememberVerificationAttempt:registrationAttempts.remember,
      readVerificationAttempt:registrationAttempts.read,
      clearVerificationAttempt:registrationAttempts.clear,
    }),
    [controller, snapshot, registrationAttempts],
  );

  // Public forms retain their local state during interactive authentication.
  // Authenticated consumers still remount on every logical session change.
  const consumerKey = snapshot.status === "authenticated" ? snapshot.sessionVersion : "public";
  return <AuthContext.Provider value={value}><Fragment key={consumerKey}>{children}</Fragment></AuthContext.Provider>;
}

// React Fast Refresh accepts this stable hook alongside the provider components.
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth deve ser usado dentro de AuthProvider.");
  }
  return context;
}
