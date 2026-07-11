import { Doodle, TopBar } from './primitives';
import { store } from '../game/store';

interface SettingCardProps {
  label: string;
  sub: string;
  tint: string;       // soft tile background
  iconColor: string;  // icon stroke/fill
  icon: 'stetho' | 'pill' | 'cross';
  status: string;
  available?: boolean;
  onOpen?: () => void;
}

function SettingCard({ label, sub, tint, iconColor, icon, status, available, onOpen }: SettingCardProps) {
  return (
    <div
      className={available ? 'tap plush' : 'plush'}
      onClick={available ? onOpen : undefined}
      style={{
        padding: 28,
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
        cursor: available ? 'pointer' : 'default',
        opacity: available ? 1 : 0.6,
        minHeight: 260,
      }}
    >
      <div
        style={{
          width: 64,
          height: 64,
          borderRadius: 18,
          background: tint,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Doodle kind={icon} size={36} color={iconColor} />
      </div>

      <div style={{ flex: 1 }}>
        <h2 style={{ fontSize: 22, marginBottom: 6 }}>{label}</h2>
        <div style={{ fontSize: 15, lineHeight: 1.5, color: 'var(--ink-2)' }}>{sub}</div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span className={`chip ${available ? 'mint' : ''}`}>{status}</span>
        {available && (
          <span style={{ fontWeight: 700, color: 'var(--butter-deep)', fontSize: 15 }}>Enter →</span>
        )}
      </div>
    </div>
  );
}

export function ModeSelectScreen() {
  return (
    <div className="screen" style={{ background: 'transparent' }}>
      <TopBar here={0} showProfile />

      <div style={{ maxWidth: 1040, margin: '0 auto', padding: '80px 40px 48px' }}>
        <div style={{ textAlign: 'center', marginBottom: 56 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: 'var(--ink-soft)',
              marginBottom: 14,
            }}
          >
            Choose a setting
          </div>
          <h1 style={{ fontSize: 36, lineHeight: 1.1 }}>Where would you like to work?</h1>
          <p
            style={{
              fontSize: 17,
              lineHeight: 1.55,
              color: 'var(--ink-2)',
              maxWidth: 500,
              margin: '14px auto 0',
            }}
          >
            Start a polyclinic consultation now. More care settings are on the way.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 24 }}>
          <SettingCard
            label="Polyclinics"
            sub="Outpatient consultations — pick a specialty and see the next patient."
            tint="var(--mint)"
            iconColor="var(--butter-deep)"
            icon="stetho"
            status="Open now"
            available
            onOpen={() => store.setScreen('gpRoom')}
          />
          <SettingCard
            label="Services"
            sub="Imaging, labs and pharmacy — order and review investigations."
            tint="var(--sky)"
            iconColor="var(--sky-deep)"
            icon="pill"
            status="Coming soon"
          />
          <SettingCard
            label="Emergency"
            sub="ED triage and resuscitation — time-critical acute presentations."
            tint="var(--rose)"
            iconColor="var(--rose-deep)"
            icon="cross"
            status="Coming soon"
          />
        </div>
      </div>
    </div>
  );
}
