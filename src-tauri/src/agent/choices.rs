//! Provider questions are never approved by autopilot. Only a matching reply
//! from the interface supplies answers to this turn.
use super::*;
use tauri::State;

pub(super) struct Pending {
    id: String,
    questions: Value,
    reply: mpsc::Sender<Value>,
}

impl Agents {
    pub(crate) fn choose(&self, store: &Store, run: &str, questions: &Value) -> Option<Value> {
        let rows = questions.as_array()?;
        if rows.is_empty() || rows.len() > 20 || questions.to_string().len() > 64000 {
            return None;
        }
        let mut normalized = Vec::new();
        for (i, q) in rows.iter().enumerate() {
            if q["isSecret"] == true {
                return None;
            }
            let question = q["question"].as_str()?;
            let options=q["options"].as_array().into_iter().flatten().filter_map(|opt|Some(json!({"label":opt["label"].as_str()?,"note":opt["description"].as_str().unwrap_or("")}))).collect::<Vec<_>>();
            normalized.push(json!({"id":q["id"].as_str().map(String::from).unwrap_or_else(||i.to_string()),"title":q["header"].as_str().unwrap_or(""),"text":question,"options":options,"many":q["multiSelect"]==true}));
        }
        let id = new_id();
        let asked = json!({"requestId":id,"questions":normalized});
        let (reply, rx) = mpsc::channel();
        {
            let db = store.conn();
            let mut s = self.lock();
            if s.closing {
                return None;
            }
            let live = s
                .runs
                .get_mut(run)
                .filter(|l| l.open() && l.choice.is_none())?;
            db.execute(
                "UPDATE agent_runs SET choices=?2 WHERE id=?1",
                params![run, asked.to_string()],
            )
            .ok()?;
            live.choice = Some(Pending {
                id,
                questions: asked["questions"].clone(),
                reply,
            });
            live.state = LiveState::Waiting;
            s.tell(run, json!({"kind":"choices","asked":asked}));
            s.tell_state(run, LiveState::Waiting);
        }
        rx.recv().ok()
    }

    pub(crate) fn chosen(
        &self,
        store: &Store,
        run: &str,
        request: &str,
        answers: Value,
    ) -> Result<()> {
        let db = store.conn();
        let mut s = self.lock();
        let live = s.runs.get_mut(run).filter(|l| l.open()).ok_or_else(gone)?;
        let pending = live
            .choice
            .as_ref()
            .filter(|p| p.id == request)
            .ok_or_else(gone)?;
        let qs = pending.questions.as_array().ok_or_else(gone)?;
        if answers.to_string().len() > 64000
            || answers.as_object().is_none_or(|a| a.len() != qs.len())
            || qs.iter().any(|q| {
                let key = q["id"].as_str().unwrap_or("");
                answers[key].as_array().is_none_or(|a| {
                    a.is_empty()
                        || (q["many"] != true && a.len() != 1)
                        || a.iter()
                            .any(|v| v.as_str().is_none_or(|s| s.trim().is_empty()))
                })
            })
        {
            return Err(AppError::Invalid(
                "Answer each question before sending.".into(),
            ));
        }
        db.execute("UPDATE agent_runs SET choices=NULL,choice_history=json_insert(choice_history,'$[#]',json_object('asked',json(choices),'answers',json(?2))) WHERE id=?1",params![run,answers.to_string()])?;
        let pending = live.choice.take().ok_or_else(gone)?;
        let running = live.questions.is_empty();
        if running {
            live.state = LiveState::Running
        }
        s.tell(run, json!({"kind":"chosen","requestId":request}));
        if running {
            s.tell_state(run, LiveState::Running)
        }
        pending.reply.send(answers).map_err(|_| gone())
    }
}

fn gone() -> AppError {
    AppError::Invalid("That question is no longer open.".into())
}

#[tauri::command(async)]
pub fn run_choose(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    run_id: String,
    request_id: String,
    answers: Value,
) -> Result<()> {
    agents.chosen(&store, &run_id, &request_id, answers)
}
