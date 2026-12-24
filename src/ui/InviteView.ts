import { wordmarkSvg } from './brand/logo'
import { qrSvg } from './QrCode'
import { isDefaultRoom } from '../core/roomAddress'
import { inviteAddress } from './LobbyAddress'
import { createdPublicRoom, exactPublicRoom } from '../../shared/publicRooms'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
/** A link into a room (none named for the public room). With `world`, an empty room rebuilds that world. */
export function inviteUrl(origin:string, room:string, world?:string):string { return inviteAddress(new URL('/',origin),room,world) }
export class InviteView {
  readonly element=document.createElement('section')
  private readonly titleEl:HTMLElement
  private readonly roomEl:HTMLElement
  private readonly qrHost:Element
  private readonly linkEl:HTMLElement
  private readonly countEl:HTMLElement
  private readonly closeBtn:HTMLButtonElement
  private readonly bellBtn:HTMLButtonElement
  private url=''
  private room:string|undefined
  private generatedTitle?:string
  private roomIsDefault=false
  private count=-1
  constructor(parent:HTMLElement, close:()=>void, copy:()=>void, bell:()=>void=()=>{}) {
    this.element.className='join-view';this.element.hidden=true;this.element.setAttribute('role','dialog');this.element.setAttribute('aria-modal','true');this.element.setAttribute('aria-label','Join this room')
    this.element.innerHTML=wordmarkSvg()+'<h1>Join this room</h1><p class="join-room"></p><div class="invite-qr"></div><p class="invite-link"></p><p class="join-count"></p><div class="join-actions"><button class="panel-action join-copy" type="button">Copy invite</button><button class="panel-action join-bell" type="button" aria-pressed="false" hidden>Tell me when someone arrives</button><button class="panel-action join-close panel-back" type="button"><span aria-hidden="true">←</span><span>Back<span class="join-key"> · J</span></span></button></div>'
    this.titleEl=this.element.querySelector('h1')!
    this.roomEl=this.element.querySelector('.join-room')!
    this.qrHost=this.element.querySelector('.invite-qr')!
    this.linkEl=this.element.querySelector('.invite-link')!
    this.linkEl.style.flexShrink='0';this.linkEl.style.maxHeight='min(22vh,8.5em)';this.linkEl.style.overflowY='auto'
    this.countEl=this.element.querySelector('.join-count')!
    this.closeBtn=this.element.querySelector<HTMLButtonElement>('.join-close')!
    this.bellBtn=this.element.querySelector<HTMLButtonElement>('.join-bell')!;this.bellBtn.addEventListener('click',bell)
    this.closeBtn.addEventListener('click',close);this.element.querySelector('.join-copy')!.addEventListener('click',copy);parent.append(this.element)
  }
  update(url:string,room:string,count:number,generatedTitle?:string):void {
    if(url!==this.url){this.url=url;renderQr(this.qrHost,url);this.linkEl.textContent=url}
    // Called often; write the DOM only when the text changes.
    // The public room is described in words; its internal name is never shown.
    if(room!==this.room){
      this.room=room;this.count=-1
      const exact = exactPublicRoom(room)
      const created = createdPublicRoom(room)
      const [base, slot] = room.split('#')
      const planet = exact && !created && publicPlanetIdentity(base.slice('public-'.length), Number(slot))
      const open = isDefaultRoom(room) || exact !== null
      this.roomIsDefault=open
      const title=open?'Join this world':'Join this room'
      this.titleEl.textContent=title;this.element.setAttribute('aria-label',title)
      this.generatedTitle = created ? generatedTitle : undefined
      this.roomEl.textContent=this.generatedTitle || (planet ? planet.name : open ? 'Public room' : room)
    } else if (generatedTitle !== this.generatedTitle && createdPublicRoom(room)) {
      this.generatedTitle = generatedTitle
      this.roomEl.textContent = generatedTitle || 'Public room'
    }
    const safeCount = Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0
    if(safeCount!==this.count){this.count=safeCount;this.countEl.textContent=`${safeCount} ${safeCount===1?'player':'players'} ${this.roomIsDefault?'here':'in this room'}`}
  }
  /** The arrival alert button (#900): shown only in the app, in a world that can alert. */
  setBell(offered:boolean,on:boolean):void {
    if(this.bellBtn.hidden===offered)this.bellBtn.hidden=!offered
    const text=on?'Arrival alert on':'Tell me when someone arrives'
    if(this.bellBtn.textContent!==text){this.bellBtn.textContent=text;this.bellBtn.setAttribute('aria-pressed',String(on))}
  }
  show():void {this.element.hidden=false;this.closeBtn.focus()}
  hide():void {this.element.hidden=true}
  dispose():void {this.element.remove()}
}
export function renderQr(host:Element,url:string):void {
  const style=(host as Partial<HTMLElement>).style
  try{
    host.replaceChildren(qrSvg(url))
    if(style){style.aspectRatio='';style.minHeight=''}
  }catch(error){
    host.textContent=error instanceof Error?error.message:'Copy the invite link to join.'
    if(style){style.aspectRatio='auto';style.minHeight='0'}
  }
}
