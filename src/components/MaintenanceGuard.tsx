import React, { useEffect, useState, useCallback, Suspense, lazy } from 'react';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  MaintenanceConfig,
  getMaintenanceStatus,
  formatTimeRemaining,
  parseMaintenanceDate,
  formatMaintenanceMessage,
} from '../types/maintenance';
import { useAuth } from '../contexts/AuthContext';
import { AlertTriangle, ArrowRight, Clock, Bell, X } from 'lucide-react';
import { useLocation, Link } from 'react-router-dom';
import { getCachedData, setCachedData, CacheTTL } from '../services/cacheService';

const MaintenanceScreen = lazy(() => import('./MaintenanceScreen'));
const MaintenanceModal = lazy(() => import('./MaintenanceModal'));

const MAINTENANCE_CACHE_KEY = 'sensei_maintenance_cfg_v1';

export default function MaintenanceGuard({ children }: { children: React.ReactNode }) {
  const { isAdmin, loading: authLoading } = useAuth();
  const location = useLocation();
  const [config, setConfig] = useState<MaintenanceConfig | null>(() =>
    getCachedData<MaintenanceConfig>(MAINTENANCE_CACHE_KEY, true)
  );
  const [loading, setLoading] = useState(() => !getCachedData<MaintenanceConfig>(MAINTENANCE_CACHE_KEY, true));
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [dismissScheduledNotice, setDismissScheduledNotice] = useState(false);

  // Precision 1-second interval for automatic start & end transitions
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const fetchConfig = useCallback(async (force = false) => {
    if (!force) {
      const fresh = getCachedData<MaintenanceConfig>(MAINTENANCE_CACHE_KEY, false);
      if (fresh) {
        setConfig(fresh);
        setLoading(false);
        return;
      }
    }
    try {
      const snap = await getDoc(doc(db, 'settings', 'maintenance'));
      const data: MaintenanceConfig = snap.exists()
        ? (snap.data() as MaintenanceConfig)
        : { enabled: false, startTime: '', endTime: '' };
      setConfig(data);
      // Cache for 5 min when normal, 1 min if active/scheduled so end-of-maintenance unlocks promptly
      setCachedData(MAINTENANCE_CACHE_KEY, data, data.enabled ? 60 * 1000 : CacheTTL.SHORT);
    } catch (err) {
      console.warn('Không thể kiểm tra trạng thái bảo trì:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfig(false);

    const handleUpdated = (e: any) => {
      if (e?.detail) {
        setConfig(e.detail);
        setCachedData(MAINTENANCE_CACHE_KEY, e.detail, e.detail.enabled ? 60 * 1000 : CacheTTL.SHORT);
      }
    };
    window.addEventListener('sensei_maintenance_updated', handleUpdated);
    return () => window.removeEventListener('sensei_maintenance_updated', handleUpdated);
  }, [fetchConfig]);

  // If user is admin and maintenance has expired past endTime, clean up Firestore enabled flag
  useEffect(() => {
    if (!isAdmin || !config || !config.enabled) return;
    const endMs = parseMaintenanceDate(config.endTime);
    if (endMs !== null && nowMs >= endMs) {
      const disabledCfg = { ...config, enabled: false, autoDisabledAt: new Date().toISOString() };
      updateDoc(doc(db, 'settings', 'maintenance'), {
        enabled: false,
        autoDisabledAt: disabledCfg.autoDisabledAt,
      })
        .then(() => {
          setConfig(disabledCfg);
          setCachedData(MAINTENANCE_CACHE_KEY, disabledCfg, CacheTTL.SHORT);
        })
        .catch((err) => console.warn('Lỗi tự động tắt bảo trì:', err));
    }
  }, [isAdmin, config, nowMs]);

  // While checking auth on initial load
  if (authLoading && loading) {
    return <>{children}</>;
  }

  const currentStatus = getMaintenanceStatus(config, nowMs);
  const endMs = parseMaintenanceDate(config?.endTime);
  const startMs = parseMaintenanceDate(config?.startTime);

  // 1. ACTIVE MAINTENANCE: Currently within scheduled window or enabled manually
  if (currentStatus === 'active') {
    // Admin bypass: grant access and show high-priority admin banner
    if (isAdmin) {
      return (
        <>
          {/* Admin warning floating banner (z-[60] stays above layout headers and mobile bars) */}
          <div className="sticky top-0 z-[60] bg-amber-500 text-slate-950 px-4 py-2 text-xs font-semibold flex items-center justify-between shadow-md">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 animate-pulse text-amber-950" />
              <span>
                <strong>Chế độ Bảo trì đang BẬT:</strong> Người dùng thông thường hiện đang bị chặn truy cập.
                {endMs && (
                  <span className="ml-1 text-amber-950 font-normal">
                    (Tự động tắt sau: <strong>{formatTimeRemaining(endMs, nowMs)}</strong>)
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdminModal(true)}
                className="px-2.5 py-1 bg-amber-950 text-amber-200 hover:bg-black rounded-lg text-xs font-bold transition-colors cursor-pointer"
              >
                Cài đặt / Tắt bảo trì
              </button>
              {location.pathname !== '/admin' && (
                <Link
                  to="/admin"
                  className="px-2.5 py-1 bg-white/20 hover:bg-white/30 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                >
                  Vào Admin <ArrowRight className="w-3 h-3" />
                </Link>
              )}
            </div>
          </div>

          {showAdminModal && (
            <Suspense fallback={null}>
              <MaintenanceModal
                isOpen={showAdminModal}
                onClose={() => setShowAdminModal(false)}
                onSaved={(newCfg) => setConfig(newCfg)}
              />
            </Suspense>
          )}

          {children}
        </>
      );
    }

    // Allow accessing /admin route for login attempt
    if (location.pathname.startsWith('/admin')) {
      return <>{children}</>;
    }

    // Non-admin visitor is gated by the maintenance screen
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
        <MaintenanceScreen config={config!} onRefresh={() => fetchConfig(true)} />
      </Suspense>
    );
  }

  // 2. SCHEDULED MAINTENANCE: Start time is in the future
  if (currentStatus === 'scheduled' && config) {
    return (
      <>
        {/* Subtle top notification for upcoming maintenance */}
        {!dismissScheduledNotice && (
          <div className="sticky top-0 z-[60] bg-blue-600 text-white px-4 py-2 text-xs font-semibold flex items-center justify-between shadow-md animate-in slide-in-from-top-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 shrink-0 animate-bounce text-blue-200" />
              <span>
                <strong>Thông báo:</strong> Hệ thống đã lên lịch bảo trì nâng cấp.{' '}
                {startMs && (
                  <span>
                    Tự động bật sau: <strong>{formatTimeRemaining(startMs, nowMs)}</strong>.
                  </span>
                )}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowAdminModal(true)}
                  className="px-2 py-0.5 bg-blue-800 hover:bg-blue-900 rounded text-[11px] font-bold transition-colors cursor-pointer"
                >
                  Chỉnh giờ
                </button>
              )}
              <button
                type="button"
                onClick={() => setDismissScheduledNotice(true)}
                className="p-1 hover:bg-blue-700 rounded transition-colors"
                title="Đóng thông báo"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {showAdminModal && (
          <Suspense fallback={null}>
            <MaintenanceModal
              isOpen={showAdminModal}
              onClose={() => setShowAdminModal(false)}
              onSaved={(newCfg) => setConfig(newCfg)}
            />
          </Suspense>
        )}

        {children}
      </>
    );
  }

  // 3. INACTIVE: Normal site access
  return <>{children}</>;
}
