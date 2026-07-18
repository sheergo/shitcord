import { useRef, useCallback, useEffect, forwardRef, useImperativeHandle } from 'react';

const StreamPane = forwardRef(function StreamPane({ onFullscreenToggle }, ref) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);

  // Render a decoded VideoFrame onto the internal canvas
  const renderFrame = useCallback((frame) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }
    const ctx = canvas.getContext('2d');
    ctx.drawImage(frame, 0, 0);
  }, []);

  const clear = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  // Expose imperative handles to parent via ref
  useImperativeHandle(ref, () => ({
    get canvas() { return canvasRef.current; },
    renderFrame,
    clear,
    requestFullscreen() {
      if (containerRef.current) containerRef.current.requestFullscreen();
    },
  }), [renderFrame, clear]);

  useEffect(() => {
    function onFullscreenChange() {
      if (!document.fullscreenElement && onFullscreenToggle) {
        // fullscreen exited externally (Escape key)
      }
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [onFullscreenToggle]);

  return (
    <div ref={containerRef} className="relative flex-1 bg-black rounded-lg overflow-hidden border border-gray-800 min-h-0">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full object-contain"
      />
      <button
        onClick={() => {
          if (!containerRef.current) return;
          if (document.fullscreenElement) {
            document.exitFullscreen();
          } else {
            containerRef.current.requestFullscreen();
          }
        }}
        className="absolute top-2 right-2 z-10 p-1.5 rounded bg-black/50 hover:bg-black/70 text-white transition-colors"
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
