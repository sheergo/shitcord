import { useRef, forwardRef, useImperativeHandle } from 'react';

const StreamPane = forwardRef(function StreamPane({ dataUrl }, ref) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);

  const renderFrame = (frame) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }
    const ctx = canvas.getContext('2d');
    ctx.drawImage(frame, 0, 0);
  };

  const clear = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  useImperativeHandle(ref, () => ({ renderFrame, clear, get canvas() { return canvasRef.current; } }), []);

  return (
    <div ref={containerRef} className="relative flex-1 bg-black overflow-hidden border-2 border-line min-h-0">
      {dataUrl ? (
        <img src={dataUrl} className="absolute inset-0 w-full h-full object-contain" alt="Screen share" />
      ) : (
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-contain" />
      )}
      <button
        onClick={() => {
          if (!containerRef.current) return;
          document.fullscreenElement
            ? document.exitFullscreen()
            : containerRef.current.requestFullscreen();
        }}
        className="absolute top-2 right-2 z-10 w-9 h-9 flex items-center justify-center bg-ink/70 border-2 border-line text-paper hover:text-blaze hover:border-blaze shadow-brut-sm transition-colors focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze"
        title="Toggle fullscreen"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
        </svg>
      </button>
    </div>
  );
});

export default StreamPane;
