export default function DesktopOnly({ feature }: { feature: string }) {
  return (
    <div className="p-6">
      <div className="max-w-xl glass rounded-2xl p-6 text-sm text-fg-2 space-y-2">
        <h1 className="text-base font-semibold text-fg">{feature}：僅桌面版</h1>
        <p>網頁版第一版不包含雷達與 AI 分析，請使用桌面版。</p>
      </div>
    </div>
  );
}
