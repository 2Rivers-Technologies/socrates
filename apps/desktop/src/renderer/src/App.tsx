import React, { useEffect, useMemo, useState } from 'react';
import type { CourseCardSummary, CoreRpcResult, VaultStatus } from '@socrates/contracts';
import { DashboardShell } from './components/DashboardShell';
import { OnboardingWizard } from './components/OnboardingWizard';
import { CorePortClient, type CoreRpcClientLike } from './lib/core-client';
import type { SocratesDesktopApi } from './types/global';

export interface AppProps {
  coreClient?: CoreRpcClientLike;
  desktopApi?: SocratesDesktopApi;
}

type BootstrapState = CoreRpcResult<'app.getBootstrapState'>;

export const App: React.FC<AppProps> = ({
  coreClient: injectedClient,
  desktopApi: injectedDesktopApi,
}) => {
  const coreClient = useMemo(
    () => injectedClient ?? new CorePortClient(),
    [injectedClient],
  );
  const desktopApi = injectedDesktopApi ?? window.socratesDesktop;

  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.__SOCRATES_CORE_CLIENT__ = coreClient;
    let cancelled = false;

    const init = async (): Promise<void> => {
      try {
        const [bootState, vStatus] = await Promise.all([
          coreClient.call('app.getBootstrapState', {}),
          desktopApi ? desktopApi.getVaultStatus() : Promise.resolve(null),
        ]);
        if (!cancelled) {
          setBootstrap(bootState);
          setVaultStatus(vStatus);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      if (!injectedClient && coreClient instanceof CorePortClient) {
        coreClient.dispose();
      }
    };
  }, [coreClient, desktopApi, injectedClient]);

  if (error) {
    return (
      <div className="min-h-screen bg-[#FBFBFD] flex items-center justify-center p-6">
        <div className="apple-card rounded-2xl max-w-md w-full p-6 space-y-3">
          <h1 className="text-base font-semibold text-red-700">Failed to connect to Core Engine</h1>
          <p className="text-xs text-[#6E6E73] leading-relaxed">{error}</p>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-screen bg-[#FBFBFD] flex items-center justify-center p-6">
        <div className="text-sm text-[#6E6E73]">Starting local Socrates engine...</div>
      </div>
    );
  }

  if (!bootstrap.onboardingComplete) {
    return (
      <OnboardingWizard
        coreClient={coreClient}
        desktopApi={desktopApi}
        vaultStatus={vaultStatus}
        onVaultStatusChange={setVaultStatus}
        onComplete={(seededCourses: CourseCardSummary[]) => {
          const totalDue = seededCourses.reduce((sum, c) => sum + c.dueCardCount, 0);
          setBootstrap({
            ...bootstrap,
            onboardingComplete: true,
            courses: seededCourses,
            totalDueCards: totalDue,
          });
        }}
      />
    );
  }

  return (
    <DashboardShell
      coreClient={coreClient}
      desktopApi={desktopApi}
      initialCourses={bootstrap.courses}
      initialTotalDueCards={bootstrap.totalDueCards}
      appliedMigrations={bootstrap.appliedMigrations}
      enginePid={bootstrap.enginePid}
      vaultStatus={vaultStatus}
      onVaultStatusChange={setVaultStatus}
    />
  );
};

export default App;
