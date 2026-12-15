import { CommentError, type CommentErrorKind, type CommentInput, type CommentResult, type CommentsGateway } from './contracts';
export interface WriterState { readonly busy: boolean; readonly uncertain: boolean; readonly issue: CommentErrorKind | null }
export class CommentWriter {
  private state:WriterState={busy:false,uncertain:false,issue:null};
  private pending:CommentInput|null=null;
  private readonly listeners=new Set<()=>void>();
  private readonly request=new AbortController();
  constructor(private readonly gateway:CommentsGateway){}
  readonly snapshot=():WriterState=>this.state;
  readonly subscribe=(listener:()=>void):(()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  dispose():void{this.request.abort();this.listeners.clear();}
  private publish(state:WriterState):void{if(!this.request.signal.aborted){this.state=state;for(const listener of this.listeners)listener();}}
  async submit(input:CommentInput):Promise<CommentResult|null>{if(this.request.signal.aborted||this.state.busy||this.pending)return null;this.pending=Object.freeze({...input});return this.send();}
  async retry():Promise<CommentResult|null>{if(this.request.signal.aborted||this.state.busy||!this.pending)return null;return this.send();}
  private async send():Promise<CommentResult|null>{
    const input=this.pending;if(!input)return null;
    this.publish({busy:true,uncertain:false,issue:null});
    try{const result=await this.gateway.mutateComment(input,this.request.signal);this.pending=null;this.publish({busy:false,uncertain:false,issue:null});return result;}
    catch(error:unknown){const kind=error instanceof CommentError?error.kind:'unavailable';const uncertain=kind==='unavailable';if(!uncertain)this.pending=null;this.publish({busy:false,uncertain,issue:kind});return null;}
  }
}
