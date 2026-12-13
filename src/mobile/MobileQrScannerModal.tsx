import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ChevronLeft, Flashlight, Image as ImageIcon, Loader2, RefreshCw, AlertCircle } from 'lucide-react';

interface MobileQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (rawText: string) => void;
}

interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
}

export const MobileQrScannerModal: React.FC<MobileQrScannerModalProps> = ({
  open,
  onClose,
  onDetected
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const detectedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [starting, setStarting] = useState(true);
  const [cameraError, setCameraError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [decodingImage, setDecodingImage] = useState(false);
  const [scanHint, setScanHint] = useState('对准电脑端 MuseDeck →「手机直连」二维码');

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const handleSuccess = useCallback(
    (raw: string) => {
      const cleaned = (raw || '').trim();
      if (!cleaned || detectedRef.current) return;
      detectedRef.current = true;
      try {
        navigator.vibrate?.(45);
      } catch {
        // ignore
      }
      stopCamera();
      onDetected(cleaned);
    },
    [onDetected, stopCamera]
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      detectedRef.current = false;
      setCameraError('');
      return;
    }

    let cancelled = false;
    detectedRef.current = false;
    setStarting(true);
    setCameraError('');
    setScanHint('正在开启相机...');

    const start = async () => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setStarting(false);
        setCameraError('当前浏览器环境暂不支持直接调用实时相机（请使用原生 App / HTTPS 页面，或点击下方「相册/拍照识码」）。');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          }
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
            if (caps && caps.torch) setTorchSupported(true);
          } catch {
            // ignore
          }
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();
        if (cancelled) return;

        setStarting(false);
        setScanHint('对准电脑端 MuseDeck →「手机直连」二维码');

        // Optional hardware-accelerated BarcodeDetector when available
        let nativeDetector: BarcodeDetectorLike | null = null;
        try {
          const BD = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike })
            .BarcodeDetector;
          if (BD) nativeDetector = new BD({ formats: ['qr_code'] });
        } catch {
          nativeDetector = null;
        }

        let lastScanAt = 0;
        let busyNative = false;

        const tick = (ts: number) => {
          if (cancelled || detectedRef.current) return;
          rafRef.current = window.requestAnimationFrame(tick);

          if (ts - lastScanAt < 120) return;
          lastScanAt = ts;

          const v = videoRef.current;
          if (!v || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) return;

          if (nativeDetector && !busyNative) {
            busyNative = true;
            nativeDetector
              .detect(v)
              .then((codes) => {
                if (!cancelled && !detectedRef.current && codes.length > 0 && codes[0]?.rawValue) {
                  handleSuccess(codes[0].rawValue);
                }
              })
              .catch(() => {
                // Fall back to jsQR cleanly
                nativeDetector = null;
              })
              .finally(() => {
                busyNative = false;
              });
          }

          // Universal jsQR frame decode (downscaled to max 640px for fast 60fps UI)
          const canvas = canvasRef.current;
          if (!canvas) return;
          const maxDim = 640;
          const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
          const w = Math.max(160, Math.round(v.videoWidth * scale));
          const h = Math.max(160, Math.round(v.videoHeight * scale));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          ctx.drawImage(v, 0, 0, w, h);
          try {
            const imgData = ctx.getImageData(0, 0, w, h);
            const result = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
            if (result?.data) {
              handleSuccess(result.data);
            }
          } catch {
            // ignore transient canvas read errors
          }
        };

        rafRef.current = window.requestAnimationFrame(tick);
      } catch (err) {
        if (cancelled) return;
        setStarting(false);
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError('未获得相机权限，请在系统设置中允许 MuseDeck 使用相机，或点击下方「相册/拍照识码」。');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError('未检测到可用摄像头，请点击下方「相册/拍照识码」或返回手动输入配对码。');
        } else {
          setCameraError(
            `无法启动相机：${err instanceof Error ? err.message : '未知错误'}（可使用下方「相册/拍照识码」）。`
          );
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, facingMode, handleSuccess, stopCamera]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet]
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleDecodeFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDecodingImage(true);
    setCameraError('');
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('图片读取失败'));
        img.src = url;
      });
      URL.revokeObjectURL(url);

      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(100, Math.round(img.naturalWidth * scale));
      const h = Math.max(100, Math.round(img.naturalHeight * scale));
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('画布初始化失败');
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(data.data, w, h, { inversionAttempts: 'attemptBoth' });
      if (decoded?.data) {
        handleSuccess(decoded.data);
      } else {
        setScanHint('未在图片中识别到清晰二维码，请放大裁剪二维码区域后重试');
        setCameraError('未在所选图片中检测到二维码，请确保二维码完整清晰。');
      }
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : '识别图片失败');
    } finally {
      setDecodingImage(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-black text-white select-none">
      {/* Hidden offscreen canvas & photo picker */}
      <canvas ref={canvasRef} className="hidden" />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleDecodeFromFile(e)}
      />

      {/* Top Safe-Area Overlay Header */}
      <div
        className="relative z-20 flex shrink-0 items-center justify-between bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3 pb-3"
        style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}
      >
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="inline-flex h-9 items-center gap-1 rounded-full bg-white/15 px-3 text-[13px] font-medium text-white backdrop-blur-md active:bg-white/25"
        >
          <ChevronLeft className="h-4 w-4" />
          返回
        </button>
        <div className="text-[14.5px] font-semibold tracking-tight">扫码一键直连</div>
        <div className="flex w-16 justify-end gap-1.5">
          {torchSupported && (
            <button
              type="button"
              onClick={() => void handleToggleTorch()}
              className={`flex h-9 w-9 items-center justify-center rounded-full backdrop-blur-md transition-colors ${
                torchOn ? 'bg-amber-400 text-black' : 'bg-white/15 text-white active:bg-white/25'
              }`}
              aria-label="手电筒"
            >
              <Flashlight className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Live Camera Viewfinder */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`h-full w-full object-cover ${cameraError ? 'opacity-20' : 'opacity-100'}`}
        />

        {/* Scanning Frame Overlay */}
        {!cameraError && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
            <div className="relative h-60 w-60 rounded-3xl shadow-[0_0_0_9999px_rgba(0,0,0,0.48)]">
              {/* Four illuminated corner brackets */}
              <span className="absolute -left-0.5 -top-0.5 h-8 w-8 rounded-tl-3xl border-l-[3.5px] border-t-[3.5px] border-emerald-400" />
              <span className="absolute -right-0.5 -top-0.5 h-8 w-8 rounded-tr-3xl border-r-[3.5px] border-t-[3.5px] border-emerald-400" />
              <span className="absolute -bottom-0.5 -left-0.5 h-8 w-8 rounded-bl-3xl border-b-[3.5px] border-l-[3.5px] border-emerald-400" />
              <span className="absolute -bottom-0.5 -right-0.5 h-8 w-8 rounded-br-3xl border-b-[3.5px] border-r-[3.5px] border-emerald-400" />
              {/* Animated scan beam */}
              <div className="absolute inset-x-4 top-1/2 h-[2px] -translate-y-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-emerald-400 to-transparent shadow-[0_0_12px_rgba(52,211,153,0.9)]" />
            </div>
            <div className="mt-6 flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-center text-[12.5px] text-white/95 backdrop-blur-md">
              {(starting || decodingImage) && <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />}
              <span>{decodingImage ? '正在识别图片中的二维码...' : scanHint}</span>
            </div>
          </div>
        )}

        {/* Camera Permission / Fallback Card */}
        {cameraError && (
          <div className="relative z-10 mx-6 w-full max-w-sm rounded-3xl border border-white/15 bg-zinc-900/95 p-5 text-center backdrop-blur-md">
            <AlertCircle className="mx-auto h-9 w-9 text-amber-400" />
            <div className="mt-2.5 text-[14.5px] font-semibold">无法直接使用实时相机</div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-zinc-300">{cameraError}</p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 py-2.5 text-[13.5px] font-semibold text-zinc-950 active:bg-emerald-400"
              >
                <ImageIcon className="h-4 w-4" />
                从相册 / 拍照识别二维码
              </button>
              <button
                type="button"
                onClick={() => {
                  setCameraError('');
                  setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-white/10 py-2.5 text-[13px] font-medium text-white active:bg-white/20"
              >
                <Camera className="h-4 w-4" />
                重新尝试开启相机
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Safe-Area Action Bar */}
      <div
        className="relative z-20 flex shrink-0 items-center justify-around bg-gradient-to-t from-black/90 via-black/75 to-transparent px-5 pt-3"
        style={{ paddingBottom: 'max(18px, env(safe-area-inset-bottom))' }}
      >
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={decodingImage}
          className="flex flex-col items-center gap-1 rounded-2xl px-4 py-2 text-[11.5px] text-white/90 active:bg-white/10"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 backdrop-blur-md">
            <ImageIcon className="h-5 w-5" />
          </span>
          <span>相册识码</span>
        </button>

        <button
          type="button"
          onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
          className="flex flex-col items-center gap-1 rounded-2xl px-4 py-2 text-[11.5px] text-white/90 active:bg-white/10"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 backdrop-blur-md">
            <RefreshCw className="h-5 w-5" />
          </span>
          <span>切换镜头</span>
        </button>

        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="flex flex-col items-center gap-1 rounded-2xl px-4 py-2 text-[11.5px] text-white/90 active:bg-white/10"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 backdrop-blur-md">
            <ChevronLeft className="h-5 w-5" />
          </span>
          <span>手动输入</span>
        </button>
      </div>
    </div>
  );
};
