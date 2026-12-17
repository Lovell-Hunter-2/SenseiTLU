import React, { useEffect, useRef, useState } from "react";
import { useBannerConfig } from "../hooks/useBannerConfig";
import { isBuiltInMascotSrc, normalizeMascotSrc, withMascotVersion } from "../types/banner";
import { ensureModelViewerLoaded } from "../utils/modelViewerLoader";

const FALLBACK_MASCOT = "/capytlu.glb";

// Session-level verification cache so returning to Home doesn't repeat HEAD requests
const verifiedMascotSrcCache = new Map<string, string>();

// Type declarations cho JSX
declare global {
  namespace JSX {
    interface IntrinsicElements {
      "model-viewer": React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string;
          alt?: string;
          "auto-rotate"?: boolean | string;
          "rotation-per-second"?: string;
          "camera-controls"?: boolean | string;
          "disable-zoom"?: boolean | string;
          "animation-name"?: string;
          autoplay?: boolean | string;
          loading?: "auto" | "lazy" | "eager";
          exposure?: string | number;
          "shadow-intensity"?: string | number;
          "shadow-softness"?: string | number;
          "interaction-prompt"?: "auto" | "when-focused" | "none";
          "camera-orbit"?: string;
          "min-camera-orbit"?: string;
          "max-camera-orbit"?: string;
          "environment-image"?: string;
          "tone-mapping"?: string;
          "field-of-view"?: string;
          style?: React.CSSProperties;
          class?: string;
        },
        HTMLElement
      >;
    }
  }
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "model-viewer": React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string;
          alt?: string;
          "auto-rotate"?: boolean | string;
          "rotation-per-second"?: string;
          "camera-controls"?: boolean | string;
          "disable-zoom"?: boolean | string;
          "animation-name"?: string;
          autoplay?: boolean | string;
          loading?: "auto" | "lazy" | "eager";
          exposure?: string | number;
          "shadow-intensity"?: string | number;
          "shadow-softness"?: string | number;
          "interaction-prompt"?: "auto" | "when-focused" | "none";
          "camera-orbit"?: string;
          "min-camera-orbit"?: string;
          "max-camera-orbit"?: string;
          "environment-image"?: string;
          "tone-mapping"?: string;
          "field-of-view"?: string;
          style?: React.CSSProperties;
          class?: string;
        },
        HTMLElement
      >;
    }
  }
}

interface Mascot3DProps {
  className?: string;
  trackMouse?: boolean;
  src?: string;
}

// Hàm gia tốc mượt mà sinh động tự nhiên (smooth ease-in-out)
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export const Mascot3D: React.FC<Mascot3DProps> = ({ className = "", trackMouse = true, src }) => {
  const bannerConfig = useBannerConfig();
  const requestedSrc = src ? normalizeMascotSrc(src) : normalizeMascotSrc(bannerConfig.mainMascot);
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => verifiedMascotSrcCache.get(requestedSrc) || requestedSrc);
  const [hasModelError, setHasModelError] = useState(false);
  const [isVisibleInViewport, setIsVisibleInViewport] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);
  const [isModelLoaded, setIsModelLoaded] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const modelRef = useRef<HTMLElement | null>(null);
  const tiltRef = useRef<HTMLDivElement | null>(null);

  const versionedSrc = withMascotVersion(resolvedSrc);

  // 1. Viewport observation + deferred idle load so critical page content paints first
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let idleHandle: number | null = null;
    let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const activate = () => {
      if (cancelled) return;
      setIsVisibleInViewport(true);
      ensureModelViewerLoaded()
        .then(() => {
          if (!cancelled) setViewerReady(true);
        })
        .catch(() => {
          if (!cancelled) setHasModelError(true);
        });
    };

    const scheduleActivation = () => {
      if (typeof (window as any).requestIdleCallback === "function") {
        idleHandle = (window as any).requestIdleCallback(activate, { timeout: 650 });
      } else {
        fallbackTimeout = setTimeout(activate, 120);
      }
    };

    if (typeof IntersectionObserver === "undefined") {
      scheduleActivation();
      return () => {
        cancelled = true;
        if (idleHandle !== null && typeof (window as any).cancelIdleCallback === "function") {
          (window as any).cancelIdleCallback(idleHandle);
        }
        if (fallbackTimeout) clearTimeout(fallbackTimeout);
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          scheduleActivation();
        }
      },
      { rootMargin: "80px" }
    );

    observer.observe(el);

    return () => {
      cancelled = true;
      observer.disconnect();
      if (idleHandle !== null && typeof (window as any).cancelIdleCallback === "function") {
        (window as any).cancelIdleCallback(idleHandle);
      }
      if (fallbackTimeout) clearTimeout(fallbackTimeout);
    };
  }, []);

  // 2. Verify model file exists at most once per session (or skip if already in SW Cache Storage)
  useEffect(() => {
    if (!isVisibleInViewport) return;
    let cancelled = false;
    setHasModelError(false);
    setIsModelLoaded(false);

    const cachedResolved = verifiedMascotSrcCache.get(requestedSrc);
    if (cachedResolved) {
      setResolvedSrc(cachedResolved);
      return;
    }

    setResolvedSrc(requestedSrc);

    const verifySrc = async () => {
      if (!requestedSrc || requestedSrc === FALLBACK_MASCOT || isBuiltInMascotSrc(requestedSrc) || !requestedSrc.startsWith("/")) {
        verifiedMascotSrcCache.set(requestedSrc, requestedSrc);
        return;
      }

      // Skip network HEAD if SW Cache Storage already holds a valid cached copy
      try {
        if (typeof caches !== "undefined") {
          const cachedResp = await caches.match(withMascotVersion(requestedSrc));
          if (cachedResp && cachedResp.ok && !(cachedResp.headers.get("content-type") || "").includes("text/html")) {
            verifiedMascotSrcCache.set(requestedSrc, requestedSrc);
            return;
          }
        }
      } catch (_) {}

      try {
        const res = await fetch(withMascotVersion(requestedSrc), { method: "HEAD" });
        if (cancelled) return;
        const contentType = res.headers.get("content-type") || "";
        if (!res.ok || contentType.includes("text/html")) {
          console.warn(`[Mascot3D] ${requestedSrc} unavailable (${res.status}, ${contentType}), falling back to ${FALLBACK_MASCOT}`);
          verifiedMascotSrcCache.set(requestedSrc, FALLBACK_MASCOT);
          setResolvedSrc(FALLBACK_MASCOT);
        } else {
          verifiedMascotSrcCache.set(requestedSrc, requestedSrc);
        }
      } catch (_) {}
    };

    verifySrc();

    return () => {
      cancelled = true;
    };
  }, [requestedSrc, isVisibleInViewport]);

  // 3. Attach interaction, animation & load listeners once model-viewer element is ready
  useEffect(() => {
    if (!viewerReady || hasModelError) return;
    const viewer = modelRef.current as any;
    if (!viewer) return;

    viewer.minimumRenderScale = 1;

    const handleModelLoad = () => {
      setIsModelLoaded(true);
    };

    const handleModelError = () => {
      if (resolvedSrc !== FALLBACK_MASCOT) {
        console.warn(`[Mascot3D] Failed to load ${resolvedSrc}, falling back to ${FALLBACK_MASCOT}`);
        verifiedMascotSrcCache.set(requestedSrc, FALLBACK_MASCOT);
        setResolvedSrc(FALLBACK_MASCOT);
      } else {
        setHasModelError(true);
      }
    };

    viewer.addEventListener("load", handleModelLoad);
    viewer.addEventListener("error", handleModelError);

    let isInteracting = false;
    let interactionTimeout: ReturnType<typeof setTimeout> | null = null;
    let animationFrameId: number;

    const handleInteractionStart = () => {
      isInteracting = true;
      if (interactionTimeout) {
        clearTimeout(interactionTimeout);
        interactionTimeout = null;
      }
    };

    const handleInteractionEnd = () => {
      if (interactionTimeout) clearTimeout(interactionTimeout);
      interactionTimeout = setTimeout(() => {
        isInteracting = false;
        stepStartTime = performance.now();
      }, 1600);
    };

    const handleCameraChange = (e: any) => {
      if (e.detail?.source === "user-interaction") {
        handleInteractionStart();
        handleInteractionEnd();
      }
    };

    viewer.addEventListener("camera-change", handleCameraChange);
    viewer.addEventListener("pointerdown", handleInteractionStart);
    window.addEventListener("pointerup", handleInteractionEnd);
    viewer.addEventListener("touchstart", handleInteractionStart, { passive: true });
    window.addEventListener("touchend", handleInteractionEnd, { passive: true });

    // Kiểm tra thiết bị có con trỏ chuột (desktop/laptop)
    const hasFinePointer = typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches;
    const enableMouseTracking = trackMouse && hasFinePointer;

    let lastMouseMoveTime = 0;
    let mousePos = { x: -1, y: -1 };
    let isMouseActive = false;

    const handleMouseMove = (e: MouseEvent) => {
      mousePos.x = e.clientX;
      mousePos.y = e.clientY;
      lastMouseMoveTime = performance.now();
      isMouseActive = true;
    };

    const handleMouseLeave = () => {
      isMouseActive = false;
    };

    if (enableMouseTracking) {
      window.addEventListener("mousemove", handleMouseMove, { passive: true });
      document.addEventListener("mouseleave", handleMouseLeave);
    }

    // Kịch bản chuyển động tự nhiên: góc nhìn ngang tầm mắt (pitch 76°-84°) giữ mặt chính diện đáng yêu
    const POSES = [
      { yaw: 0, pitch: 80.0, tilt: 0, lift: 0, moveDuration: 1.0, pauseDuration: 0.6 },
      // Quay sang trái với vẻ tò mò, nghiêng đầu nhẹ
      { yaw: -16.5, pitch: 78.5, tilt: 3.2, lift: 0, moveDuration: 0.75, pauseDuration: 0.8 },
      // Trôi chậm rãi về gần giữa, nhìn nhẹ xuống hướng người dùng
      { yaw: -3, pitch: 77.0, tilt: 0.8, lift: -1.0, moveDuration: 1.6, pauseDuration: 0.6 },
      // Ngước mặt lên trên rõ rệt
      { yaw: 6, pitch: 84.0, tilt: -1.6, lift: 2.5, moveDuration: 1.1, pauseDuration: 0.8 },
      // Quay sang phải quan sát
      { yaw: 17.5, pitch: 79.0, tilt: -3.5, lift: 0.5, moveDuration: 0.8, pauseDuration: 0.8 },
      // Nhìn nhẹ xuống dưới chếch phải
      { yaw: 7, pitch: 77.5, tilt: -1.0, lift: -0.5, moveDuration: 1.1, pauseDuration: 0.5 },
    ];

    let currentPoseIdx = 0;
    let nextPoseIdx = 1;
    let isMoving = true;
    let stepStartTime = performance.now();
    let lastTime = stepStartTime;

    // Trạng thái góc nhìn hiện tại
    let curYaw = 0;
    let curPitch = 80;
    let curTilt = 0;
    let curLift = 0;

    const animate = (currentTime: number) => {
      if (!isInteracting && viewer) {
        const dt = Math.min(0.1, (currentTime - lastTime) / 1000);

        // Chuột không di chuyển sau 2.5s thì tự chuyển sang trạng thái thư giãn (idle)
        if (isMouseActive && currentTime - lastMouseMoveTime > 2500) {
          isMouseActive = false;
          stepStartTime = currentTime;
        }

        if (enableMouseTracking && isMouseActive && mousePos.x >= 0 && mousePos.y >= 0) {
          // --- CHẾ ĐỘ DÕI THEO CON TRỎ CHUỘT ---
          const rect = viewer.getBoundingClientRect();
          const centerX = rect.left + rect.width / 2;
          const centerY = rect.top + rect.height / 2;

          const deltaX = mousePos.x - centerX;
          const deltaY = mousePos.y - centerY;

          const screenW = window.innerWidth || 1200;
          const screenH = window.innerHeight || 800;

          // Chuẩn hóa tỷ lệ lệch từ -1 (chuột ở bên trái) đến +1 (chuột ở bên phải)
          const normX = Math.max(-1, Math.min(1, deltaX / (screenW * 0.75)));
          const normY = Math.max(-1, Math.min(1, deltaY / (screenH * 0.75)));

          // Góc quay ngang theo chuột: sang trái quay trái, sang phải quay phải
          const targetYaw = -normX * (normX < 0 ? 22 : 14);

          // Góc nhìn dọc giữ ở độ cao tầm mắt (75° - 84.5°) để che vệt đỉnh đầu
          const targetPitch = Math.max(75.0, Math.min(84.5, 80.0 - normY * 6.5));

          // Nâng nhẹ thân người lên khi ngước nhìn lên cao để tạo hiệu ứng ngước sống động
          const targetLift = normY < 0 ? -normY * 4.0 : 0;

          // Nghiêng đầu tự nhiên theo hướng chuột
          const targetTilt = normX * 3.0;

          // Nội suy mượt mà (exponential damping)
          const lerpSpeed = 1 - Math.exp(-6.5 * dt);
          curYaw += (targetYaw - curYaw) * lerpSpeed;
          curPitch += (targetPitch - curPitch) * lerpSpeed;
          curTilt += (targetTilt - curTilt) * lerpSpeed;
          curLift += (targetLift - curLift) * lerpSpeed;
        } else {
          // --- CHẾ ĐỘ LINH VẬT TỰ NHIÊN (IDLE / KHÔNG CÓ CHUỘT / TRÊN ĐIỆN THOẠI) ---
          const fromPose = POSES[currentPoseIdx];
          const toPose = POSES[nextPoseIdx];

          let targetYaw = 0;
          let targetPitch = 74;
          let targetTilt = 0;
          let targetLift = 0;

          if (isMoving) {
            const elapsed = (currentTime - stepStartTime) / 1000;
            const progress = Math.min(1, elapsed / toPose.moveDuration);
            const t = easeInOutCubic(progress);

            targetYaw = fromPose.yaw + (toPose.yaw - fromPose.yaw) * t;
            targetPitch = fromPose.pitch + (toPose.pitch - fromPose.pitch) * t;
            targetTilt = fromPose.tilt + (toPose.tilt - fromPose.tilt) * t;
            targetLift = fromPose.lift + (toPose.lift - fromPose.lift) * t;

            if (progress >= 1) {
              isMoving = false;
              stepStartTime = currentTime;
            }
          } else {
            // Trạng thái dừng: thở nhẹ & lắc lư vi mô
            const holdElapsed = (currentTime - stepStartTime) / 1000;
            const breath = Math.sin(holdElapsed * 3) * 0.4;
            const microTilt = Math.cos(holdElapsed * 2.5) * 0.3;

            targetYaw = toPose.yaw + breath * 0.6;
            targetPitch = Math.min(84.5, toPose.pitch + breath * 0.4);
            targetTilt = toPose.tilt + microTilt;
            targetLift = toPose.lift + Math.sin(holdElapsed * 3) * 0.5;

            if (holdElapsed >= toPose.pauseDuration) {
              currentPoseIdx = nextPoseIdx;
              nextPoseIdx = (nextPoseIdx + 1) % POSES.length;
              isMoving = true;
              stepStartTime = currentTime;
            }
          }

          // Chuyển tiếp êm ái sang tư thế đích
          const lerpSpeed = 1 - Math.exp(-7.0 * dt);
          curYaw += (targetYaw - curYaw) * lerpSpeed;
          curPitch += (targetPitch - curPitch) * lerpSpeed;
          curTilt += (targetTilt - curTilt) * lerpSpeed;
          curLift += (targetLift - curLift) * lerpSpeed;
        }

        // Cập nhật lên DOM (nghiêng đầu + nâng người nhẹ khi ngước lên)
        if (tiltRef.current) {
          tiltRef.current.style.transform = `translateY(${-curLift.toFixed(2)}px) rotate(${curTilt.toFixed(2)}deg)`;
        }

        try {
          viewer.cameraOrbit = `${curYaw.toFixed(2)}deg ${curPitch.toFixed(2)}deg 100%`;
        } catch (_) {}
      }

      lastTime = currentTime;
      animationFrameId = requestAnimationFrame(animate);
    };

    animationFrameId = requestAnimationFrame(animate);

    return () => {
      viewer.removeEventListener("load", handleModelLoad);
      viewer.removeEventListener("error", handleModelError);
      cancelAnimationFrame(animationFrameId);
      if (interactionTimeout) clearTimeout(interactionTimeout);
      viewer.removeEventListener("camera-change", handleCameraChange);
      viewer.removeEventListener("pointerdown", handleInteractionStart);
      window.removeEventListener("pointerup", handleInteractionEnd);
      viewer.removeEventListener("touchstart", handleInteractionStart);
      window.removeEventListener("touchend", handleInteractionEnd);

      if (enableMouseTracking) {
        window.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseleave", handleMouseLeave);
      }
    };
  }, [trackMouse, versionedSrc, resolvedSrc, requestedSrc, hasModelError, viewerReady]);

  return (
    <div
      ref={containerRef}
      className={`relative w-24 h-28 sm:w-28 sm:h-32 transition-transform duration-300 ease-out hover:scale-110 cursor-grab active:cursor-grabbing select-none drop-shadow-[0_12px_20px_rgba(0,0,0,0.45)] ${className}`}
    >
      <div
        ref={tiltRef}
        className="w-full h-full origin-bottom relative"
        style={{ transform: "translateY(0px) rotate(0deg)" }}
      >
        {hasModelError ? (
          <img
            src="/senseitlu_main%20(removed).png"
            alt="Capybara Mascot"
            loading="lazy"
            decoding="async"
            className="w-full h-full object-contain pointer-events-none select-none"
            draggable={false}
          />
        ) : (
          <>
            {!isModelLoaded && (
              <div
                aria-hidden="true"
                className="absolute inset-2 rounded-full bg-slate-200/20 dark:bg-slate-800/30 animate-pulse flex items-center justify-center pointer-events-none"
              >
                <div className="w-5 h-5 border-2 border-blue-400/50 border-t-transparent rounded-full animate-spin" />
              </div>
            )}
            {viewerReady && isVisibleInViewport && (
              <model-viewer
                key={versionedSrc}
                ref={modelRef as any}
                src={versionedSrc}
                alt="Capybara Mascot 3D"
                loading="lazy"
                camera-controls
                disable-zoom
                camera-orbit="0deg 78deg 100%"
                min-camera-orbit="-30deg 70deg 100%"
                max-camera-orbit="30deg 85deg 100%"
                field-of-view="28deg"
                environment-image="neutral"
                tone-mapping="neutral"
                exposure="1.2"
                shadow-intensity="1"
                shadow-softness="0.3"
                animation-name="idle"
                autoplay
                interaction-prompt="none"
                style={{
                  width: "100%",
                  height: "100%",
                  backgroundColor: "transparent",
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default Mascot3D;
