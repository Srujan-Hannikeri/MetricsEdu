import React, { useEffect, useState } from 'react';

export default function LiveClock({ variant = 'navbar' }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(new Date()); };
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  const date = now.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  if (variant === 'tracker') return <>
    <div className="text-lg sm:text-xl font-black font-mono text-[#00C49F] tracking-widest">{time}</div>
    <div className="text-[10px] text-slate-400 font-mono">{date}</div>
  </>;
  if (variant === 'drawer') return <>
    <span>{time}</span><span>{date}</span>
  </>;
  return <>
    <div className="text-xs font-black font-mono text-[#00C49F] tracking-widest leading-none">{time}</div>
    <div className="text-[9px] text-slate-400 font-mono mt-0.5">{date}</div>
  </>;
}
