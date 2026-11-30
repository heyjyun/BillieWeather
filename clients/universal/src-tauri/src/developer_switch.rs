//! Native execution is off at process startup. Replacing the WebView does not
//! restore an earlier grant. A switch transition invalidates every running future.
use std::{future::Future, sync::LazyLock};
use tokio::sync::watch;

static ENABLED: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::channel(false).0);

pub fn enabled() -> bool {
    *ENABLED.borrow()
}

async fn gated<T>(mut state: watch::Receiver<bool>, work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    if !*state.borrow_and_update() {
        return Err(r#"{"code":"unavailable_here"}"#.into());
    }
    tokio::select! {
        biased;
        _ = state.changed() => Err(r#"{"code":"cancelled"}"#.into()),
        result = work => result,
    }
}

pub async fn run<T>(work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    gated(ENABLED.subscribe(), work).await
}

use crate::local_ai::common::{AiError, AiResult, Requests};

static CONSENTS: Requests = Requests::new();

pub fn cancel_consent(request_id: &str) {
    CONSENTS.cancel(request_id);
}

fn feature_label(feature: &str, provider: &str) -> AiResult<&'static str> {
    if matches!(provider, "codex" | "claude_code") && !matches!(feature, "evaluation" | "statistics" | "optimization" | "learning" | "connection_test") {
        return Err(AiError::code("permission_denied"));
    }
    match feature {
        "connection_test" => Ok("Synthetic connection test"),
        "insight" => Ok("AI Insight"), "assistant" => Ok("AI Assistant"),
        "analysis" => Ok("Financial analysis"), "overview" => Ok("Financial overview"),
        "budget" => Ok("Budget recommendations"), "report" => Ok("Financial report explanations"),
        "forecast" => Ok("Cash-flow interpretation"), "classification" => Ok("Transaction classification"),
        "rules" => Ok("Rule proposals"), "document" => Ok("Receipt understanding"),
        "evaluation" => Ok("Synthetic regression evaluation"),
        "statistics" => Ok("Synthetic forecast performance"),
        "optimization" => Ok("Synthetic System 0 optimization proposal"),
        "learning" => Ok("Synthetic learning evaluation"),
        _ => Err(AiError::code("unsupported_capability")),
    }
}

/// The OS owns this confirmation. Direct renderer calls and a fabricated revision
/// cannot approve sending a prompt. A single confirmation authorizes one call.
pub async fn confirm(app: &tauri::AppHandle, request_id: Option<&str>, feature: &str, provider: &str, model: &str, destination: &str) -> AiResult<()> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    if request_id.is_some() && feature == "connection_test" {
        return Err(AiError::code("permission_denied"));
    }
    let label = feature_label(feature, provider)?;
    if model.is_empty() || model.len() > 120 || !model.bytes().all(|c| c.is_ascii_alphanumeric() || b"_-.:/@+".contains(&c)) {
        return Err(AiError::code("invalid_response"));
    }
    let registration = CONSENTS.register(request_id.unwrap_or("native-connection-test"))?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let message = format!("{label} requests one inference.\nProvider: {provider}\nModel: {model}\nDestination: {destination}");
    app.dialog().message(message).title("BillieWeather Dev · Personal AI")
        .buttons(MessageDialogButtons::OkCancelCustom("Allow once".into(), "Cancel".into()))
        .show(move |approved| { let _ = tx.send(approved); });
    if accepted(registration.signal(), rx, std::time::Duration::from_secs(60)).await && enabled() {
        Ok(())
    } else {
        Err(AiError::code("consent_required"))
    }
}

async fn accepted(cancel: watch::Receiver<bool>, answer: tokio::sync::oneshot::Receiver<bool>, timeout: std::time::Duration) -> bool {
    tokio::select! {
        biased;
        _ = crate::local_ai::common::cancelled(cancel) => false,
        result = tokio::time::timeout(timeout, answer) => matches!(result, Ok(Ok(true))),
    }
}

#[tauri::command]
pub async fn developer_ai_set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    if !crate::variant::developer_ai_allowed(&app.config().identifier) {
        return Err(r#"{"code":"unavailable_here"}"#.into());
    }
    ENABLED.send_if_modified(|previous| {
        let changed = *previous != enabled;
        *previous = enabled;
        changed
    });
    if !enabled {
        crate::chatgpt::cancel_pending_authorization();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn consent_requires_a_timely_affirmative_native_answer() {
        let (stop, signal) = watch::channel(false);
        for expected in [true, false] {
            let (send, answer) = tokio::sync::oneshot::channel();
            send.send(expected).unwrap();
            assert_eq!(accepted(signal.clone(), answer, std::time::Duration::from_secs(1)).await, expected);
        }
        let (_pending, answer) = tokio::sync::oneshot::channel();
        assert!(!accepted(signal.clone(), answer, std::time::Duration::from_millis(1)).await);
        stop.send_replace(true);
        let (send, answer) = tokio::sync::oneshot::channel();
        send.send(true).unwrap();
        assert!(!accepted(signal, answer, std::time::Duration::from_secs(1)).await);
    }

    #[test]
    fn only_named_feature_scopes_and_synthetic_agent_tasks_reach_confirmation() {
        assert!(feature_label("unassigned", "openai").is_err());
        assert!(feature_label("classification", "codex").is_err());
        assert!(feature_label("evaluation", "codex").is_ok());
    }

    #[tokio::test]
    async fn closed_switch_never_polls_work_and_disabling_drops_active_work() {
        let (tx, rx) = watch::channel(false);
        assert!(gated::<()>(rx.clone(), async { panic!("dispatched while disabled") }).await.is_err());
        tx.send_replace(true);
        let (started, ready) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(gated::<()>(rx, async {
            started.send(()).unwrap();
            std::future::pending().await
        }));
        ready.await.unwrap();
        tx.send_replace(false);
        assert!(task.await.unwrap().unwrap_err().contains("cancelled"));
    }
}
