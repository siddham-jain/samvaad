import { useEffect } from 'react';
import { store } from '../game/store';

export function SplashScreen() {
  // Click anywhere or hit space → onboarding (first run) or home (returning).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        store.beginFromSplash();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      className="screen bg-peach-soft"
      onClick={() => store.beginFromSplash()}
      style={{ position: 'relative', cursor: 'pointer' }}
    >
      {/* Center stage */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 32,
        }}
      >
        <div className="popin" style={{ animationDelay: '.05s' }}>
          <div
            style={{
              fontFamily: 'Manrope',
              fontWeight: 800,
              fontSize: 156,
              lineHeight: 1,
              letterSpacing: '-0.05em',
              color: 'var(--ink)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            Sam<span style={{ color: 'var(--butter-deep)' }}>vaad</span>
          </div>
        </div>

        <div
          className="popin"
          style={{
            animationDelay: '.15s',
            fontSize: 24,
            fontWeight: 700,
            color: 'var(--ink)',
            background: 'white',
            padding: '10px 22px',
            border: '1.5px solid var(--line)',
            borderRadius: 'var(--r-pill)',
            boxShadow: 'var(--plush-tiny)',
          }}
        >
          Clinical conversations — in every patient's language.
        </div>

        <div className="popin breathe" style={{ animationDelay: '.3s', marginTop: 24 }}>
          <button
            type="button"
            className="btn-plush primary"
            style={{ fontSize: 22, padding: '18px 38px' }}
            onClick={(e) => {
              e.stopPropagation();
              store.beginFromSplash();
            }}
          >
            ▸ Tap to begin
          </button>
        </div>

        <div
          className="popin"
          style={{
            animationDelay: '.45s',
            fontSize: 13,
            color: 'var(--ink-2)',
            fontWeight: 700,
            marginTop: 8,
          }}
        >
          press{' '}
          <span
            style={{
              background: 'white',
              padding: '2px 10px',
              border: '1px solid var(--line)',
              borderRadius: 8,
              boxShadow: '0 2px 0 var(--line)',
            }}
          >
            space
          </span>{' '}
          to continue
        </div>
      </div>

      {/* Foreground hill */}
      <svg
        style={{ position: 'absolute', bottom: -2, left: 0, width: '100%' }}
        viewBox="0 0 1200 120"
        preserveAspectRatio="none"
      >
        <path
          d="M 0 60 Q 300 0 600 50 T 1200 50 V 120 H 0 Z"
          fill="#D6EDE7"
          stroke="var(--line)"
          strokeWidth="4"
        />
      </svg>
    </div>
  );
}
