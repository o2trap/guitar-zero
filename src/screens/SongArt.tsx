import { useState } from 'react';
import { artFromId, initials } from '../ui/art';

/**
 * Song artwork. YouTube songs use the video thumbnail URL (i.ytimg.com) as a
 * plain <img> — never fetched or stored by us; offline it falls back to the
 * generated art.
 */
export function SongArt({ id, title, art, badge }: { id: string; title: string; art?: string; badge?: string }) {
  const [failed, setFailed] = useState(false);
  const img = art && !failed;
  return (
    <div className="gz-art-wrap">
      {img ? (
        <img className="gz-art" src={art} alt="" draggable={false} loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <div className="gz-art gz-art--gen" style={{ background: artFromId(id).background }} aria-hidden="true">
          <span>{initials(title)}</span>
        </div>
      )}
      {badge && <span className="gz-art__badge">{badge}</span>}
    </div>
  );
}
