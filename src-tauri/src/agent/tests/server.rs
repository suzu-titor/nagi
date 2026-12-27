#![cfg(windows)]
use super::*;
#[test]
fn codex_asks_before_the_command_and_reports_its_exit(){
    let w=World::new();
    let t=w.thread();
    let node=find_program("node",std::env::var_os("PATH")).expect("Node is installed");
    let script=w.at("server.cjs");
    fs::write(&script,r#"
const send=v=>console.log(JSON.stringify(v));
const params={threadId:"thread",turnId:"turn"};
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,result}=JSON.parse(line);
 if(method==="initialize") send({id,result:{}});
 if(method==="thread/start") send({id,result:{thread:{id:"thread"}}});
 if(method==="turn/start"){
    send({id,result:{turn:{id:"turn"}}});
    send({id:42,method:"item/commandExecution/requestApproval",params:{...params,command:"test"}});
 }
 if(id===42 && result?.decision==="accept"){
    send({method:"item/completed",params:{...params,item:{id:"cmd",type:"commandExecution",command:"test",status:"completed",exitCode:0,aggregatedOutput:"ok"}}});
    send({method:"turn/completed",params:{...params,turn:{id:"turn",status:"completed"}}});
 }
});
"#).unwrap();
    let cli=w.script(&[&format!(r#""{}" "{}""#,node.display(),script.display())]);
    let mut req=w.build(&t,Provider::Codex,cli);
    req.permission=Some(Permission::All);
    w.sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
    let id=start_build(&w.core,req).unwrap();
    eventually("approval",||w.agents.state_of(&id)==Some("waiting"));
    let request=w.shown(&t).runs[0].approvals[0].request_id.clone();
    w.agents.respond(&w.store,&id,&request,Answer::Allow).unwrap();
    assert_eq!(w.ended(&id).0,"done");
    assert_eq!(json!(w.shown(&t).runs[0].transcript)[0]["exitCode"],0);
}
