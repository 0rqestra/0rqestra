import React, { createContext, useContext } from 'react';

// Profile pictures of the people around you (friends, teammates, you), by user id, from the Teams
// view. Anywhere a person is shown by their initials, a picture shows instead when they have one.
export const AvatarsContext = createContext({});

const ok = (v) => typeof v === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v);

export function Pic({ userId, text, className = '', avatars = null, children = null, style = undefined }) {
  const context = useContext(AvatarsContext);
  const src = (avatars || context || {})[userId];
  return <span className={`${className} ${ok(src) ? 'has-picture' : ''}`.trim()} style={style} aria-hidden="true">{ok(src) ? <img src={src} alt=""/> : text}{children}</span>;
}

// Who else is in a shared project, in its header: their faces with a presence dot, the people who are here first,
// like the faces at the top of a Figma file or a Google Doc. It opens Access, where the full list is.
export function ProjectPeople({ people, onOpen }) {
  if (!people?.shown?.length) return null;
  return (
    <button type="button" className="people-pile" title={people.label} aria-label={`${people.label}. Manage access`} onClick={onOpen}>
      {/* The first face lies on top, so each presence dot stays visible over the next face. */}
      {people.shown.map((p, i) => <Pic key={p.userId} userId={p.userId} text={p.initials} className={`fr-avatar fr-avatar-sm people-face is-${p.status}`} style={{ zIndex: people.shown.length - i }}><i className={`fr-dot fr-dot-${p.status}`}/></Pic>)}
      {people.more > 0 && <span className="people-more">+{people.more}</span>}
    </button>
  );
}
