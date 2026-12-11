export default function Logo() {
  return (
    <span className="logo">
      <svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
        <path fill="currentColor" d="M4 8a2 2 0 0 1 2-2h20a2 2 0 0 1 2 2v4a4 4 0 0 0 0 8v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4a4 4 0 0 0 0-8z" />
        <path stroke="var(--paper)" strokeWidth="1.5" strokeDasharray="2 2" d="M20 8v16" />
      </svg>
      <span>Billetterie</span>
    </span>
  );
}
