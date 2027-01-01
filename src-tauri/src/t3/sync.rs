//! Keeps Nagi's projects and the ones in Build the same. Each side can change while the other is
//! not looking, so both are compared with how they last agreed.
use serde::{Deserialize, Serialize};

/// A project both sides have, as they last agreed on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pair {
    /// Nagi's id and the one in Build. They differ for a folder that was in Build already.
    pub workspace: String,
    pub project: String,
    pub name: String,
    pub path: String,
    /// Taken out of Build there. Nagi keeps it, and it comes back when it is built in again.
    #[serde(default)]
    pub away: bool,
    /// Build has been told that nothing may run in it.
    #[serde(default)]
    pub resting: bool,
    /// Taken off Nagi's list. Its conversations stay in Build, out of sight, for when the folder
    /// is opened again.
    #[serde(default)]
    pub gone: bool,
}

/// A project of Nagi that has a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Here {
    pub id: String,
    pub name: String,
    pub path: String,
    pub trusted: bool,
}

/// A project in Build.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct There {
    pub id: String,
    pub title: String,
    pub path: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Both have it. Nothing to do but to remember it.
    Pair(Pair),
    /// Make it in Build.
    Add(Here),
    /// Give it Nagi's name in Build.
    NameThere(Pair),
    /// Give it Build's name in Nagi.
    NameHere(Pair),
    /// It is off Nagi's list: it keeps its conversations, out of sight, and nothing runs in it.
    Leave(Pair),
    /// Not trusted any more: it stays with its conversations, and nothing runs in it.
    Rest(Pair),
    /// Build has a folder that Nagi does not know, or did not trust before.
    TakeIn(There),
}

pub fn same_folder(a: &str, b: &str) -> bool {
    let plain = |path: &str| {
        path.replace('/', "\\")
            .trim_start_matches(r"\\?\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    plain(a) == plain(b)
}

/// What has to happen for the two to agree. The pairs to remember are in the steps, except that
/// `Add` and `TakeIn` make theirs once the other side has answered.
pub fn steps(agreed: &[Pair], here: &[Here], there: &[There]) -> Vec<Step> {
    let mut steps = Vec::new();
    let known = |one: &Here| agreed.iter().any(|pair| pair.workspace == one.id);
    for pair in agreed {
        let ours = here.iter().find(|one| one.id == pair.workspace);
        let theirs = there.iter().find(|one| one.id == pair.project);
        match (ours, theirs) {
            (None, None) => {}
            (None, Some(_)) => steps.push(Step::Leave(Pair {
                gone: true,
                resting: true,
                ..pair.clone()
            })),
            // Remembered, so that it does not come back by itself.
            (Some(_), None) => steps.push(Step::Pair(Pair {
                away: true,
                ..pair.clone()
            })),
            (Some(ours), Some(theirs)) => {
                let now = Pair {
                    path: ours.path.clone(),
                    away: false,
                    resting: !ours.trusted,
                    gone: false,
                    ..pair.clone()
                };
                let named = |name: &str| Pair {
                    name: name.to_owned(),
                    ..now.clone()
                };
                // Saying the name again also says that the project is trusted again.
                let woken = pair.resting && ours.trusted;
                if woken || (ours.name != pair.name && ours.name != theirs.title) {
                    steps.push(Step::NameThere(named(&ours.name)));
                } else if theirs.title != ours.name {
                    steps.push(Step::NameHere(named(&theirs.title)));
                } else {
                    steps.push(Step::Pair(named(&ours.name)));
                }
                if !ours.trusted {
                    steps.push(Step::Rest(named(&ours.name)));
                }
            }
        }
    }
    let new_there = |one: &&There| !agreed.iter().any(|pair| pair.project == one.id);
    // One that was taken off the list is there for its folder, should that be opened again.
    let left = |one: &There| {
        let mut pairs = agreed.iter();
        pairs.any(|pair| {
            pair.project == one.id && !here.iter().any(|ours| ours.id == pair.workspace)
        })
    };
    for ours in here.iter().filter(|one| one.trusted && !known(one)) {
        let theirs = there
            .iter()
            .filter(|one| new_there(one) || left(one))
            .find(|one| same_folder(&one.path, &ours.path));
        steps.push(match theirs {
            Some(theirs) => Step::NameThere(Pair {
                workspace: ours.id.clone(),
                project: theirs.id.clone(),
                name: ours.name.clone(),
                path: ours.path.clone(),
                away: false,
                resting: false,
                gone: false,
            }),
            None => Step::Add(ours.clone()),
        });
    }
    for theirs in there.iter().filter(new_there) {
        let taken = here
            .iter()
            .any(|one| one.trusted && !known(one) && same_folder(&one.path, &theirs.path));
        if !taken {
            steps.push(Step::TakeIn(theirs.clone()));
        }
    }
    steps
}

#[cfg(test)]
mod tests {
    use super::*;

    fn here(id: &str, name: &str, trusted: bool) -> Here {
        Here {
            id: id.into(),
            name: name.into(),
            path: format!(r"C:\work\{id}"),
            trusted,
        }
    }
    fn there(id: &str, title: &str) -> There {
        There {
            id: id.into(),
            title: title.into(),
            path: format!(r"C:\work\{id}"),
        }
    }
    fn pair(id: &str, name: &str) -> Pair {
        Pair {
            workspace: id.into(),
            project: id.into(),
            name: name.into(),
            path: format!(r"C:\work\{id}"),
            away: false,
            resting: false,
            gone: false,
        }
    }

    #[test]
    fn a_trusted_project_is_added_and_an_untrusted_one_is_not() {
        let ours = [here("a", "Harbour", true), here("b", "Tides", false)];
        assert_eq!(
            steps(&[], &ours, &[]),
            [Step::Add(here("a", "Harbour", true))]
        );
    }

    #[test]
    fn the_name_that_changed_since_wins() {
        let agreed = [pair("a", "Harbour")];
        let renamed_here = steps(
            &agreed,
            &[here("a", "Port", true)],
            &[there("a", "Harbour")],
        );
        assert_eq!(renamed_here, [Step::NameThere(pair("a", "Port"))]);
        let renamed_there = steps(
            &agreed,
            &[here("a", "Harbour", true)],
            &[there("a", "Quay")],
        );
        assert_eq!(renamed_there, [Step::NameHere(pair("a", "Quay"))]);
        let the_same = steps(&agreed, &[here("a", "Quay", true)], &[there("a", "Quay")]);
        assert_eq!(the_same, [Step::Pair(pair("a", "Quay"))]);
    }

    #[test]
    fn removed_in_nagi_goes_there_too_but_never_the_other_way() {
        let agreed = [pair("a", "Harbour")];
        let left = Pair {
            gone: true,
            resting: true,
            ..pair("a", "Harbour")
        };
        assert_eq!(
            steps(&agreed, &[], &[there("a", "Harbour")]),
            [Step::Leave(left.clone())]
        );
        assert_eq!(
            steps(std::slice::from_ref(&left), &[], &[there("a", "Harbour")]),
            [Step::Leave(left.clone())],
            "said again, and not taken for a new one"
        );
        // Opened again, the folder has its conversations again.
        let again = Here {
            path: r"C:\work\a".into(),
            ..here("b", "Harbour", true)
        };
        assert_eq!(
            steps(
                std::slice::from_ref(&left),
                &[again],
                &[there("a", "Harbour")]
            ),
            [
                Step::Leave(left),
                Step::NameThere(Pair {
                    workspace: "b".into(),
                    ..pair("a", "Harbour")
                })
            ]
        );
        let away = Pair {
            away: true,
            ..pair("a", "Harbour")
        };
        let ours = [here("a", "Harbour", true)];
        assert_eq!(steps(&agreed, &ours, &[]), [Step::Pair(away.clone())]);
        assert_eq!(
            steps(std::slice::from_ref(&away), &ours, &[]),
            [Step::Pair(away)],
            "and it stays away"
        );
    }

    #[test]
    fn untrusted_rests_with_its_conversations() {
        let found = steps(
            &[pair("a", "Harbour")],
            &[here("a", "Harbour", false)],
            &[there("a", "Harbour")],
        );
        let resting = Pair {
            resting: true,
            ..pair("a", "Harbour")
        };
        assert_eq!(
            found,
            [Step::Pair(resting.clone()), Step::Rest(resting.clone())]
        );
        let trusted_again = steps(
            &[resting],
            &[here("a", "Harbour", true)],
            &[there("a", "Harbour")],
        );
        assert_eq!(trusted_again, [Step::NameThere(pair("a", "Harbour"))]);
    }

    #[test]
    fn the_same_folder_is_one_project_whatever_its_id() {
        let theirs = There {
            id: "x".into(),
            title: "harbour".into(),
            path: "c:/Work/A/".into(),
        };
        let found = steps(&[], &[here("a", "Harbour", true)], &[theirs]);
        let one = Pair {
            project: "x".into(),
            ..pair("a", "Harbour")
        };
        assert_eq!(found, [Step::NameThere(one)]);
    }

    #[test]
    fn a_folder_opened_in_build_comes_to_nagi() {
        let theirs = there("x", "Quay");
        assert_eq!(
            steps(&[], &[], std::slice::from_ref(&theirs)),
            [Step::TakeIn(theirs.clone())]
        );
        // Choosing it there is the choice to build in it, so a project Nagi has gets trusted.
        let ours = Here {
            id: "a".into(),
            ..here("x", "Quay", false)
        };
        assert_eq!(
            steps(&[], &[ours], std::slice::from_ref(&theirs)),
            [Step::TakeIn(theirs)]
        );
    }
}
