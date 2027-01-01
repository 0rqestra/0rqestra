import { describe, expect, it } from 'vitest';
import { byActivity, CHAT_WINDOW, chatList, chatTitle, earlierStart, ensureGeneral, firstShownMessage, GENERAL_ID, isGeneral, messagesEnter, removeChat, startChat, switchChat, unsentChat, withActivity, withChats } from './chats.mjs';

const user = (text) => ({ id: text, kind: 'user', text });
const base = { id: 'p1', name: 'P', graph: { nodes: [], edges: [] }, messages: [user('Bygg en träningslogg'), { id: 'a', kind: 'assistant', text: 'Ok' }] };

describe('conversations in a project', () => {
  it('names a conversation after its first question', () => {
    expect(chatTitle([user('  Hur  räknar jag kalorier? ')])).toBe('Hur räknar jag kalorier?');
    expect(chatTitle([user('x'.repeat(80))])).toHaveLength(48);
    expect(chatTitle([])).toBe('New chat');
  });

  it('turns the old single chat into the first conversation', () => {
    const p = withChats(base, 5);
    expect(p).toMatchObject({ chatId: 'c0', chats: [{ id: 'c0', title: 'Bygg en träningslogg', updatedAt: 5 }] });
    expect(p.messages).toBe(base.messages);
    expect(withChats(p)).toBe(p);
  });

  it('starts a new conversation and keeps the old one, then switches back', () => {
    let p = startChat(base, 'c1', 10);
    expect(p.chatId).toBe('c1');
    expect(p.messages).toEqual([]);
    expect(p.chats.find((c) => c.id === 'c0').messages).toEqual(base.messages);
    expect(startChat(p, 'c2', 11)).toBe(p);
    p = { ...p, messages: [user('Vad är 2+2?')] };
    expect(chatList(p).map((c) => [c.title, c.current])).toEqual([['Vad är 2+2?', true], ['Bygg en träningslogg', false]]);
    p = switchChat(p, 'c0', 20);
    expect(p.messages).toEqual(base.messages);
    expect(p.chats.find((c) => c.id === 'c1')).toMatchObject({ title: 'Vad är 2+2?', messages: [user('Vad är 2+2?')] });
    expect(p.chats.find((c) => c.id === 'c0').messages).toBeUndefined();
    expect(switchChat(p, 'nope')).toBe(p);
  });

  it('removes a conversation, and opens another (or a new one) when it was the open one', () => {
    let p = startChat(base, 'c1', 10);
    p = { ...p, messages: [user('Hej')] };
    const removed = removeChat(p, 'c1', 'c9', 30);
    expect(removed.chatId).toBe('c0');
    expect(removed.messages).toEqual(base.messages);
    expect(removed.chats.map((c) => c.id)).toEqual(['c0']);
    expect(chatList({ ...withChats(base), messages: [] })).toEqual([]);
    const last = removeChat(withChats(base), 'c0', 'c9', 30);
    expect(last).toMatchObject({ chatId: 'c9', messages: [], chats: [{ id: 'c9' }] });
    expect(removeChat(p, 'c0', 'x').chats.map((c) => c.id)).toEqual(['c1']);
  });
});

describe('Ask anything', () => {
  it('exists once, first, with only a Manager', () => {
    const projects = ensureGeneral([base]);
    expect(projects.map((p) => p.id)).toEqual([GENERAL_ID, 'p1']);
    expect(projects[0].graph.nodes.map((n) => n.role)).toEqual(['Manager']);
    expect(ensureGeneral(projects)).toBe(projects);
    expect(isGeneral(projects[0])).toBe(true);
    expect(isGeneral(base)).toBe(false);
  });
});

import { addChats, clipTitle, needsProject, renameChat, withAutoChatName } from './chats.mjs';
import { renameProject } from './project-removal.mjs';
describe('Imported chats keep their names', () => {
  it('keeps the title from the file while open and after switching away', () => {
    let p = { id: 'general', messages: [{ kind: 'user', text: 'hej' }], chats: [{ id: 'c0', title: 'Chat', updatedAt: 1 }], chatId: 'c0' };
    p = addChats(p, [{ id: 'c9', title: 'Matteprov', named: true, updatedAt: 5, messages: [{ kind: 'user', text: 'Hjälp mig med derivator' }] }]);
    p = switchChat(p, 'c9', 10);
    expect(chatList(p).find((c) => c.id === 'c9').title).toBe('Matteprov');
    p = switchChat(p, 'c0', 20);
    expect(chatList(p).find((c) => c.id === 'c9').title).toBe('Matteprov');
    expect(chatList(p).find((c) => c.id === 'c0').title).toBe('hej');
  });
});

describe('Leaving an empty chat', () => {
  it('does not keep an empty conversation when switching to another', () => {
    let p = { id: 'general', messages: [], chats: [{ id: 'c0', title: 'Chat', updatedAt: 1 }, { id: 'c1', title: 'Fotosyntes', updatedAt: 2, messages: [{ kind: 'user', text: 'hej' }] }], chatId: 'c0' };
    p = switchChat(p, 'c1', 10);
    expect(p.chats.map((c) => c.id)).toEqual(['c1']);
    expect(p.chatId).toBe('c1');
  });
});

 describe('standalone chat naming',()=>{
  it('names the new workspace from the first user message and never overwrites it',()=>{
    const empty={...base,name:'New chat',messages:[],autoTitle:true};
    expect(withAutoChatName(empty)).toBe(empty);
    const named=withAutoChatName({...empty,messages:[user('Pythagoras sats')]});
    expect(named).toMatchObject({name:'Pythagoras sats',autoTitle:false});
    expect(withAutoChatName({...named,messages:[user('Another topic')]}).name).toBe('Pythagoras sats');
  });
  it('takes a short title from the first team plan, once, unless the person renamed it',()=>{
    const team=(goal)=>({id:`t-${goal}`,kind:'team',run:{goal,tasks:[]}});
    const ask=user('Build a website for my padel club with booking and opening hours');
    let p=withAutoChatName({...base,name:'New chat',messages:[ask],autoTitle:true});
    expect(p).toMatchObject({name:'Build a website for my padel club with booking…',autoTitle:false,autoNamed:true});
    p=withAutoChatName({...p,messages:[ask,team('A website for a padel club')]});
    expect(p).toMatchObject({name:'A website for a padel club',autoNamed:false});
    // A later plan does not rename it again.
    expect(withAutoChatName({...p,messages:[...p.messages,team('Make the header blue')]}).name).toBe('A website for a padel club');
    // The plan in the same update as the first message names it at once.
    expect(withAutoChatName({...base,name:'New chat',autoTitle:true,messages:[ask,team('A website for a padel club')]}).name).toBe('A website for a padel club');
    // A name the person chose stays.
    const renamed=renameProject([{...base,name:'x',messages:[ask],autoNamed:true}],base.id,'Padel')[0];
    expect(withAutoChatName({...renamed,messages:[ask,team('A website for a padel club')]}).name).toBe('Padel');
  });
  it('takes the title from the Manager\'s plan when no team run follows, as on the web when the cloud start is refused',()=>{
    const ask=user('Build a website for my padel club with booking and opening hours');
    const plan=JSON.stringify({goal:'A website for a padel club',team:[],tasks:[{id:'t1',title:'Build the page',role:'Developer',goal:'Build it'}]});
    const answer=(status)=>({id:'a1',kind:'assistant',status,text:`I'll have the team build it.\n<orqestra-plan>\n${plan}\n</orqestra-plan>`});
    const named=withAutoChatName({...base,name:'New chat',autoTitle:true,messages:[ask]});
    // Still streaming: no title from a plan that is not complete.
    expect(withAutoChatName({...named,messages:[ask,answer('streaming')]}).name).toBe(named.name);
    expect(withAutoChatName({...named,messages:[ask,answer('done')]})).toMatchObject({name:'A website for a padel club',autoNamed:false});
    // A plan made by the planning step.
    const planned={id:'a2',kind:'assistant',status:'done',text:'',planning:{status:'done',plan:{goal:'A launch plan for my app',tasks:[]}}};
    expect(withAutoChatName({...named,messages:[ask,planned]}).name).toBe('A launch plan for my app');
    // An answer without a plan leaves the name.
    expect(withAutoChatName({...named,messages:[ask,{id:'a3',kind:'assistant',status:'done',text:'Here is how.'}]}).name).toBe(named.name);
  });
  it('names the chat when a reply is complete, not only when the app changes the project itself',()=>{
    const app=readFileSync(new URL('./App.jsx',import.meta.url),'utf8');
    expect(app).toContain("return done?withAutoChatName(next):next;}));}");
    expect(app).toContain('function patchProject(patch) {setProjects(ps=>ps.map(p=>p.id===project.id?withAutoChatName(withActivity(p,{...p,...patch})):p));}');
  });
  it('cuts a long title after a whole word',()=>{
    expect(clipTitle('Build a website for my padel club with booking and opening hours')).toBe('Build a website for my padel club with booking…');
    expect(clipTitle('Bygg en hemsida åt min padelklubb, med bokning och öppettider')).toBe('Bygg en hemsida åt min padelklubb, med bokning…');
    expect(clipTitle('x'.repeat(80))).toHaveLength(48);
    expect(clipTitle('  Short  ')).toBe('Short');
  });
  it('preserves a renamed recent chat through switching',()=>{
    let p=renameChat(withChats(base),'c0','Matematik');
    p=startChat(p,'c1',10);p=switchChat(p,'c0',20);
    expect(chatList(p)[0].title).toBe('Matematik');
  });
});

describe('Native visuals stay in the chat', () => {
  it('does not turn a native mathematical visual into a project', () => {
    expect(needsProject('Skapa en interaktiv 3D-yta för z = sin(x)*cos(y)', () => true)).toBe(false);
    expect(needsProject('Bygg en app med en 3D-graf')).toBe(true);
  });
});

// Philip's test on Windows, 1 January 2027: the exact prompt stayed in Chats and was drawn as a 3D graph, because the
// window knew "spel" but not "racingspel". The window now reads main's buildIntent, with the chat's messages.
describe('a product to build becomes a project, whatever its words', () => {
  const RACING = 'Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.';
  it('the racing prompt', () => {
    expect(needsProject(RACING)).toBe(true);
  });
  it.each(['Skapa ett plattformsspel', 'Bygg en webbshop för kläder', 'Skapa en bokningssida för min frisörsalong', 'Gör ett schackprogram', 'Skapa en 3D-flygsimulator', 'Bygg ett CRM för mitt företag', 'Make a Discord bot that posts the weather'])('%s', (text) => {
    expect(needsProject(text)).toBe(true);
  });
  it('questions and explanations stay answers', () => {
    expect(needsProject('Hur bygger man ett racingspel?')).toBe(false);
    expect(needsProject('Förklara hur en webbshop fungerar')).toBe(false);
  });
  it('a follow-up to a product the chat asked for', () => {
    const messages = [{ id: 'u1', kind: 'user', text: 'Skapa en app för padelbokningar' }, { id: 'a1', kind: 'assistant', text: 'Vill du ha inloggning?' }];
    expect(needsProject('Ja, bygg det', () => false, messages)).toBe(true);
    expect(needsProject('Lägg till en karta över banorna', () => false, messages)).toBe(true);
    expect(needsProject('Lägg till en karta över banorna')).toBe(false);
  });
});

describe('the messages a long chat renders', () => {
  it('opens a chat on its newest messages', () => {
    expect(firstShownMessage(300, null, 'p:c')).toBe(300 - CHAT_WINDOW);
    expect(firstShownMessage(12, null, 'p:c')).toBe(0);
    // Saved for another chat: this one starts at its own newest messages.
    expect(firstShownMessage(300, { key: 'p:other', from: 0 }, 'p:c')).toBe(240);
  });

  it('keeps earlier messages shown, and new messages add to the end', () => {
    expect(firstShownMessage(300, { key: 'p:c', from: 120 }, 'p:c')).toBe(120);
    expect(firstShownMessage(320, { key: 'p:c', from: 240 }, 'p:c')).toBe(240);
    // A cleared or shorter chat never starts past its end.
    expect(firstShownMessage(0, { key: 'p:c', from: 240 }, 'p:c')).toBe(0);
  });

  it('shows earlier messages a window at a time, down to the first', () => {
    expect(earlierStart(240)).toBe(180);
    expect(earlierStart(30)).toBe(0);
    expect(earlierStart(0)).toBe(0);
  });
});

describe('new messages easing in', () => {
  it('eases in what a new last message brings in the same chat', () => {
    expect(messagesEnter({ sameChat: true, lastChanged: true, fresh: 2 })).toBe(true);
    expect(messagesEnter({ sameChat: true, lastChanged: true, fresh: 1 })).toBe(true);
  });

  it('keeps still a chat that opens, earlier messages, a reply that changes shape, and a list drawn again', () => {
    expect(messagesEnter({ sameChat: false, lastChanged: true, fresh: 60 })).toBe(false);
    expect(messagesEnter({ sameChat: true, lastChanged: false, fresh: 60 })).toBe(false);
    expect(messagesEnter({ sameChat: true, lastChanged: false, fresh: 1 })).toBe(false);
    expect(messagesEnter({ sameChat: true, lastChanged: true, fresh: 61 })).toBe(false);
    expect(messagesEnter({ sameChat: true, lastChanged: true, fresh: 0 })).toBe(false);
  });
});

import { windowTitle, openChatName } from './chats.mjs';
import { readFileSync } from 'node:fs';

describe('the window title', () => {
  it('counts the chats with an answer you have not read yet', () => {
    expect(windowTitle('Orqestra', 0)).toBe('Orqestra');
    expect(windowTitle('Orqestra')).toBe('Orqestra');
    expect(windowTitle('Orqestra', 2)).toBe('(2) Orqestra');
    expect(windowTitle('Orqestra Dev', 1)).toBe('(1) Orqestra Dev');
    expect(windowTitle('Orqestra', 140)).toBe('(99+) Orqestra');
  });

  it('names the open chat before the app, and only the app while the chat is new', () => {
    expect(windowTitle('Orqestra', 0, 'A website for a padel club')).toBe('A website for a padel club – Orqestra');
    expect(windowTitle('Orqestra', 3, 'Pong')).toBe('(3) Pong – Orqestra');
    expect(windowTitle('Orqestra Dev', 0, 'New chat')).toBe('Orqestra Dev');
    expect(windowTitle('Orqestra', 0, '  ')).toBe('Orqestra');
  });

  it('takes the name of the conversation open in Chats, or of the project', () => {
    const general = { id: 'general', kind: 'general', name: 'Chats', chatId: 'c2', chats: [{ id: 'c1', title: 'Old question' }, { id: 'c2', title: 'New chat' }], messages: [{ id: 'm1', kind: 'user', text: 'How do I center a div?' }] };
    expect(openChatName(general)).toBe('How do I center a div?');
    expect(openChatName({ ...general, messages: [] })).toBe('');
    expect(openChatName({ ...general, chats: [{ id: 'c1', title: 'Old question' }, { id: 'c2', title: 'Centering', named: true }] })).toBe('Centering');
    expect(openChatName({ id: 'p1', name: 'Pong for two', messages: [] })).toBe('Pong for two');
    expect(openChatName(undefined)).toBe('');
  });

  it('follows the unread answers in the app', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('const unreadChats=Object.keys(unread).length;');
    expect(app).toContain('const titleChat=openChatName(project);');
    expect(app).toContain('useEffect(()=>{document.title=windowTitle(flavor.name,unreadChats,titleChat);},[flavor.name,unreadChats,titleChat]);');
    expect(app).not.toContain('document.title=flavor.name;');
  });
});

import { swapDraft } from './chats.mjs';

describe('a half-written message stays with its chat, as in ChatGPT and Claude', () => {
  it('puts the text away under the chat it was written in and gives the other chat its own', () => {
    const drafts = new Map();
    expect(swapDraft(drafts, 'bananas', 'half a message for Bananas', 'apples')).toBe('');
    expect(swapDraft(drafts, 'apples', 'and one for Apples', 'bananas')).toBe('half a message for Bananas');
    expect(swapDraft(drafts, 'bananas', 'half a message for Bananas, longer', 'apples')).toBe('and one for Apples');
    expect(swapDraft(drafts, 'apples', '', 'bananas')).toBe('half a message for Bananas, longer');
    // A blank box leaves nothing behind.
    expect(drafts.has('apples')).toBe(false);
    expect(swapDraft(drafts, 'bananas', '   ', 'new')).toBe('');
    expect(drafts.size).toBe(0);
  });
  it('is wired into the message box, and New chat no longer wipes the draft of the chat you came from', async () => {
    const fs = await import('node:fs');
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain('setInput(swapDraft(drafts.current,before,inputText.current,draftKey));},[draftKey,setInput]);');
    // The draft key is the chat's queue key, so each chat under General has its own.
    expect(app).toContain('const draftKey=queueKey(project);');
    expect(app).toContain("switchProject(p.id);setView('chat');setDialog(null);setTimeout(");
  });
});

describe('Recent: the chat you used last first, as in Claude and ChatGPT', () => {
  const chat = (id, more = {}) => ({ id, name: id, standaloneChat: true, messages: [], ...more });

  it('notes when you send a message in a chat, and not when a reply or a card arrives', () => {
    const before = chat('c', { messages: [user('Hi')] });
    expect(withActivity(before, { ...before, messages: [...before.messages, user('Again')] }, 5000).lastActive).toBe(5000);
    const replied = { ...before, messages: [...before.messages, { id: 'r', kind: 'assistant', text: 'Hello' }] };
    expect(withActivity(before, replied, 5000)).toBe(replied);
    // A rename or a setting changes nothing either.
    const renamed = { ...before, name: 'Other' };
    expect(withActivity(before, renamed, 5000)).toBe(renamed);
    // An edited message is sent again with a new id, so it counts.
    expect(withActivity(before, { ...before, messages: [user('Hi, edited')] }, 6000).lastActive).toBe(6000);
  });

  it('lists the most recently used first, and chats not used since then newest first, after them', () => {
    const list = [chat('old'), chat('used-early', { lastActive: 100 }), chat('newer'), chat('used-late', { lastActive: 200 })];
    expect(byActivity(list).map((c) => c.id)).toEqual(['used-late', 'used-early', 'newer', 'old']);
    // Before any chat has been used, the order is the one Recent had: the newest first.
    expect(byActivity([chat('a'), chat('b'), chat('c')]).map((c) => c.id)).toEqual(['c', 'b', 'a']);
    expect(byActivity([chat('x', { lastActive: 'soon' }), chat('y')]).map((c) => c.id)).toEqual(['y', 'x']);
  });

  it('is what the sidebar lists under Recent, without a New chat nothing was sent in', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('const recentProjects=byActivity(localProjects.filter(p=>!p.pinned&&p.standaloneChat&&(!unsentChat(p)||filesIn(p.id))));');
  });

  // Seen in the app 2026-12-28: New chat, then back to another chat without writing, left an empty "New chat" in Recent
  // (one more each time). ChatGPT and Claude list a chat once something was sent in it.
  it('knows a New chat nothing was sent in, and New chat opens that one again', () => {
    const blank = { id: 'b', standaloneChat: true, autoTitle: true, messages: [] };
    expect(unsentChat(blank)).toBe(true);
    expect(unsentChat({ ...blank, messages: undefined })).toBe(true);
    expect(unsentChat({ ...blank, messages: [{ id: 'm', kind: 'user', text: 'Hi' }] })).toBe(false);
    // Pinned or named on purpose: kept in the list.
    expect(unsentChat({ ...blank, pinned: true })).toBe(false);
    expect(unsentChat({ ...blank, autoTitle: false })).toBe(false);
    // Projects and Chats are not chats from New chat.
    expect(unsentChat({ id: 'p', messages: [] })).toBe(false);
    expect(unsentChat({ id: GENERAL_ID, kind: 'general', messages: [] })).toBe(false);
    expect(unsentChat(null)).toBe(false);
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("const unsent=!pinned&&projects.find(p=>p.id!==project.id&&unsentChat(p)&&!filesIn(p.id)&&!anyReplying(p.id));");
    // Files and replies are kept per chat, so a project is looked up through every chat it has.
    expect(app).toContain("const filesIn=pid=>Object.keys(pendingFiles).some(k=>k.startsWith(`${pid}:`)&&pendingFiles[k]?.length);");
    expect(app).toContain("const anyReplying=pid=>Object.keys(replying).some(k=>k.startsWith(`${pid}:`)&&replying[k]);");
    expect(app).toContain("if(unsent){switchProject(unsent.id);setView('chat');setDialog(null);setInput('');");
    // Reply and file state are keyed by chat (slotKey): a lookup by project id alone is always empty.
    expect(app).not.toMatch(/(replying|pendingFiles)\[(project\.id|p\.id|pid|projectId)\]/);
  });
});
