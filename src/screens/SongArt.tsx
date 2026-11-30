import { artFromId, initials } from '../ui/art';

export function SongArt({ id, title, art }: { id: string; title: string; art?: string }) {
  if (art) return <img className="gz-art" src={art} alt="" draggable={false} />;
  return (
    <div className="gz-art gz-art--gen" style={{ background: artFromId(id).background }} aria-hidden="true">
      <span>{initials(title)}</span>
    </div>
  );
}
