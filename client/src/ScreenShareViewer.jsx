export default function ScreenShareViewer({ screenTrack }) {
  if (!screenTrack || !screenTrack.dataUrl) {
    return (
      <div className="flex-1 flex items-center justify-center bg-gray-900 rounded-lg m-4 border border-gray-800">
        <div className="text-center">
          <p className="text-5xl mb-3">{'📺'}</p>
          <p className="text-gray-500 text-sm">No one is sharing their screen</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 m-4 rounded-lg overflow-hidden bg-black border border-gray-800">
      <img
        src={screenTrack.dataUrl}
        alt="Screen share"
        className="w-full h-full object-contain"
      />
    </div>
  );
}
