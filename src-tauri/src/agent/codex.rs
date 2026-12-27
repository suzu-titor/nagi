//! Codex app-server v2 over stdio. The server never gets a token from Nagi.
use super::{approval::{Answer,Question},delegate,protocol::{self,Item},quiet,runs::{BuildRequest,Core},session::{self,Format,Pipe,Session,Steering},timeline::{self,Timeline,text},Permission};
use crate::{error::{AppError,Result},files::plain};
use serde_json::{Value,json};
use std::{collections::HashSet,path::Path,sync::mpsc::Sender};

pub fn input(message:&str)->Value{json!([{"type":"text","text":message,"text_elements":[]}])}

fn policy(permission:Permission)->(&'static str,&'static str){
    match permission{
        Permission::All=>("untrusted","read-only"),
        Permission::Edits=>("untrusted","workspace-write"),
        Permission::Auto=>("never","danger-full-access"),
    }
}

fn fail(message:&str)->AppError{
    AppError::Unavailable(if message.trim().is_empty(){"Codex stopped before the turn finished.".into()}else{protocol::clip(message)})
}

pub(super) fn initialize(pipe:&Pipe)->Result<()>{
    pipe.send(json!({"id":1,"method":"initialize","params":{
        "clientInfo":{"name":"nagi","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}
    }}))?;
    reply(pipe,1)?;
    pipe.send(json!({"method":"initialized"}))
}

fn next(pipe:&Pipe)->Result<Value>{
    let line=pipe.next().map_err(|e|fail(&e))?;
    serde_json::from_str(&line).map_err(|_|fail("Codex returned an unreadable message."))
}

pub(super) fn reply(pipe:&Pipe,id:u64)->Result<Value>{
    loop{
        let frame=next(pipe)?;
        if frame["method"].is_string(){
            if !frame["id"].is_null(){unsupported(pipe,&frame["id"])?}
        }else if frame["id"]==id{
            if frame["error"].is_object(){return Err(fail(text(&frame["error"]["message"])))}
            return Ok(frame["result"].clone())
        }
    }
}

fn unsupported(pipe:&Pipe,id:&Value)->Result<()>{
    pipe.send(json!({"id":id,"error":{"code":-32601,"message":"This request is unavailable in Nagi."}}))
}

fn handle(core:Core,run:String,channel:Sender<String>,frame:Value){
    let p=&frame["params"];
    let result=match text(&frame["method"]){
        "item/tool/requestUserInput"=>{
            let answered=core.store.with(|s|core.agents.choose(s,&run,&p["questions"]));
            let mut answers=json!({});
            if let Some(Value::Object(map))=answered{for (key,values) in map{answers[key]=json!({"answers":values})}}
            json!({"answers":answers})
        }
        method=>{
            let name=match method{
                "item/fileChange/requestApproval"=>"File change",
                "item/permissions/requestApproval"=>"Additional permissions",
                _=>"Command",
            };
            let answer=core.store.with(|s|core.agents.ask(s,&run,Question{name:name.into(),input:p.clone()}));
            if method=="item/permissions/requestApproval"{
                let permissions=if answer==Answer::Allow{p["permissions"].clone()}else{json!({})};
                json!({"permissions":permissions,"scope":"turn"})
            }else{
                json!({"decision":if answer==Answer::Allow{"accept"}else{"decline"}})
            }
        }
    };
    let _=channel.send(format!("{}\n",json!({"id":frame["id"],"result":result})));
}

#[derive(Default)]
struct Turn{
    timeline:Timeline,
    streamed:HashSet<String>,
    proposals:std::collections::HashMap<String,Value>,
}
impl Turn{
    fn read(&mut self,core:&Core,id:&str,method:&str,p:&Value)->Result<()>{
        let key=text(&p["itemId"]);
        let delta=text(&p["delta"]);
        let say=|s:&str|{
            if !s.is_empty() && !core.agents.push(id,Item::Text{text:s.into()}){return Err(fail("This reply is too long to keep."))}
            Ok(())
        };
        match method{
            "item/agentMessage/delta"=>{self.streamed.insert(key.into());say(delta)?}
            "item/commandExecution/outputDelta"|"item/fileChange/outputDelta"|"item/reasoning/summaryTextDelta"|"item/reasoning/textDelta"=>{
                self.streamed.insert(key.into());self.timeline.output(core,id,key,delta);
            }
            "thread/tokenUsage/updated"=>{
                let usage=&p["tokenUsage"];
                let u=&usage["last"];
                timeline::tokens(core,id,json!({"input":u["inputTokens"],"output":u["outputTokens"],"cached":u["cachedInputTokens"],"context":u["totalTokens"],"contextLimit":usage["modelContextWindow"]}));
            }
            "turn/plan/updated"=>{
                let tasks=p["plan"].as_array().into_iter().flatten().take(100).map(|t|json!({"text":protocol::clip(text(&t["step"])),"state":match text(&t["status"]){"completed"=>"done","inProgress"=>"doing",_=>"open"}})).collect::<Vec<_>>();
                timeline::item(core,id,json!({"kind":"tasks","items":tasks}));
            }
            "item/started"|"item/completed"=>{
                let done=method=="item/completed";
                let it=&p["item"];
                let key=text(&it["id"]);
                let kind=text(&it["type"]);
                let streamed=self.streamed.contains(key);
                match kind{
                    "userMessage"=>{}
                    "agentMessage"=>if done&&!streamed{say(text(&it["text"]))?},
                    "plan"=>if done{timeline::item(core,id,json!({"kind":"plan","text":text(&it["text"]).chars().take(64000).collect::<String>()}))},
                    "contextCompaction"=>if done{timeline::item(core,id,json!({"kind":"compacted","before":null,"after":null}))},
                    _=>{
                        let detail=["command","tool","query","prompt","path"].iter().find_map(|k|it[*k].as_str()).or_else(||it.pointer("/changes/0/path").and_then(Value::as_str)).unwrap_or(kind);
                        self.timeline.start(core,id,key,kind,detail,&Value::Null);
                        if kind=="fileChange"&&!done&&it["changes"].to_string().len()<=64000{self.proposals.insert(key.into(),it["changes"].clone());}
                        if done{
                            self.proposals.remove(key);
                            if !streamed{
                                let output=it["aggregatedOutput"].as_str().or_else(||it.pointer("/summary/0").and_then(Value::as_str)).unwrap_or("");
                                self.timeline.output(core,id,key,output);
                            }
                            self.timeline.end(core,id,key,matches!(text(&it["status"]),"failed"|"declined"),it["exitCode"].as_i64());
                        }
                    }
                }
            }
            _=>{}
        }
        if self.streamed.len()>20000||self.proposals.len()>100{return Err(fail("Codex sent too many steps."))}
        Ok(())
    }
}

pub(super) fn run(core:&Core,id:&str,req:&BuildRequest,folder:&Path,permission:Permission)->Result<Option<String>>{
    let resume=core.store.with(|s|session::previous(s,req,id,folder))?;
    let message=session::turn_prompt(core,id,req,resume.is_some())?;
    let (approval,sandbox)=policy(permission);
    let key=json!(["codex",req.program,folder,permission]).to_string();
    let thread=&req.place.thread_id;
    let pool=core.agents.pool();
    let mut session=match pool.take(thread,&key,resume.as_deref().unwrap_or_default()){
        Some(s)=>s,
        None=>{
            let mut cmd=quiet(&req.program);
            cmd.args(["app-server","--stdio","--forced-login-method","chatgpt"]);
            let pipe=Pipe::start(cmd,folder)?;
            if !core.agents.attach(id,pipe.tree.clone()){return Err(fail(""))}
            initialize(&pipe)?;
            let mut params=json!({"cwd":plain(folder),"sandbox":sandbox,"approvalPolicy":approval,"approvalsReviewer":"user","developerInstructions":delegate::direct_rules(req.provider,false,permission)});
            let method=if let Some(native)=&resume{params["threadId"]=json!(native);params["excludeTurns"]=json!(true);"thread/resume"}else{"thread/start"};
            pipe.send(json!({"method":method,"id":2,"params":params}))?;
            let started=reply(&pipe,2)?;
            let native=text(&started["thread"]["id"]);
            if native.is_empty(){return Err(fail("Codex could not open this conversation."))}
            Session::new(pipe,key,&req.place.workspace_id,native)
        }
    };
    if !core.agents.attach(id,session.pipe.tree.clone()){return Err(fail(""))}
    session::remember(core,id,folder,&session.native)?;
    let outcome=turn(core,id,&mut session,input(&message));
    core.agents.listen(id,None);
    if outcome.is_ok()&&!core.agents.stopping(id){pool.park(thread.clone(),session)}
    Ok(outcome.err().map(|e|e.to_string()))
}

fn turn(core:&Core,id:&str,session:&mut Session,input:Value)->Result<()>{
    let pipe=&session.pipe;
    let native=&session.native;
    pipe.send(json!({"method":"turn/start","id":3,"params":{"threadId":native,"input":input}}))?;
    let mut turn=Turn::default();
    let mut active=String::new();
    loop{
        let mut frame=next(pipe)?;
        let method=text(&frame["method"]);
        let p=&frame["params"];
        if method.is_empty() {
            if frame["error"].is_object(){return Err(fail(text(&frame["error"]["message"])))}
            if frame["id"]==3{
                active=text(&frame["result"]["turn"]["id"]).to_string();
                if !active.is_empty(){core.agents.listen(id,Some(Steering{input:pipe.input.clone(),format:Format::Codex(native.clone(),active.clone())}));}
            }
            continue
        }
        if !frame["id"].is_null(){
            if p["threadId"]!=*native || (!active.is_empty()&&p["turnId"]!=active) || !matches!(method,"item/tool/requestUserInput"|"item/fileChange/requestApproval"|"item/commandExecution/requestApproval"|"item/permissions/requestApproval"){
                unsupported(pipe,&frame["id"])?;
                continue
            }
            if let Some(changes)=turn.proposals.get(text(&p["itemId"])){frame["params"]["changes"]=changes.clone();}
            let (c,run,say)=(core.clone(),id.to_string(),pipe.input.clone());
            std::thread::spawn(move||handle(c,run,say,frame));
            continue
        }
        if p["threadId"]!=*native{continue}
        if method=="turn/completed"{
            if !active.is_empty() && p["turn"]["id"]!=active{continue}
            let failed=p["turn"]["status"]!="completed";
            turn.timeline.finish(core,id,failed);
            return if failed{Err(fail(text(&p["turn"]["error"]["message"])))}else{Ok(())}
        }
        turn.read(core,id,method,p)?;
    }
}
