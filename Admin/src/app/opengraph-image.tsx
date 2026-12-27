// The preview shown when a link to this app is shared (chat apps, email). Built once at deploy time, in
// the same colours as globals.css. Applies to every page, including the public legal pages.
import { ImageResponse } from 'next/og';

export const alt = 'Crisp: voice ordering for restaurants';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 96px', background: '#f6f6f4', color: '#17181a' }}>
        <div style={{ width: 72, height: 8, borderRadius: 4, background: '#2f5bea', marginBottom: 40 }} />
        <div style={{ fontSize: 120, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1 }}>Crisp</div>
        <div style={{ fontSize: 44, color: '#66665e', marginTop: 28 }}>Voice ordering for restaurants</div>
      </div>
    ),
    size,
  );
}
