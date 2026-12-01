export default function DesktopOnly({ feature }: { feature: string }) {
  return (
    <div className="p-6">
      <div className="max-w-xl bg-slate-900 border border-slate-800 rounded-xl p-6 text-sm text-slate-300 space-y-2">
        <h1 className="text-base font-semibold text-slate-100">{feature}：僅桌面版</h1>
        <p>網頁版第一版不包含雷達與 AI 分析，請使用桌面版。</p>
      </div>
    </div>
  );
}
