use std::collections::{HashSet, VecDeque};

use uuid::Uuid;
use zhow_domain::{NextAction, ZhowProject};
use zhow_timebase::TimelineTick;

const COMMAND_HISTORY_LIMIT: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackMode {
    Edit,
    Rehearsal,
    Live,
}

impl PlaybackMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Edit => "edit",
            Self::Rehearsal => "rehearsal",
            Self::Live => "live",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportState {
    Stopped,
    Playing,
    Paused,
    Waiting,
}

impl TransportState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stopped => "stopped",
            Self::Playing => "playing",
            Self::Paused => "paused",
            Self::Waiting => "waiting",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlaybackCommandKind {
    SetMode(PlaybackMode),
    SetArmed(bool),
    Stage(Uuid),
    PlayEvent(Uuid),
    Go,
    Pause,
    Resume,
    Stop,
    Previous,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaybackCommand {
    pub command_id: String,
    pub sequence: u64,
    pub kind: PlaybackCommandKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutcome {
    pub accepted: bool,
    pub duplicate: bool,
    pub message: String,
}

impl CommandOutcome {
    fn accepted(message: impl Into<String>) -> Self {
        Self {
            accepted: true,
            duplicate: false,
            message: message.into(),
        }
    }

    fn rejected(message: impl Into<String>) -> Self {
        Self {
            accepted: false,
            duplicate: false,
            message: message.into(),
        }
    }

    fn duplicate() -> Self {
        Self {
            accepted: true,
            duplicate: true,
            message: "command already applied".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaybackSnapshot {
    pub mode: PlaybackMode,
    pub transport: TransportState,
    pub armed: bool,
    pub active_group_id: Option<Uuid>,
    pub live_event_id: Option<Uuid>,
    pub staged_event_id: Option<Uuid>,
    pub event_elapsed_tick: TimelineTick,
    pub event_duration_tick: TimelineTick,
    pub last_command_sequence: u64,
    pub last_command_id: String,
}

#[derive(Debug, Clone)]
struct PlanGroup {
    id: Uuid,
    events: Vec<PlanEvent>,
}

#[derive(Debug, Clone)]
struct PlanEvent {
    id: Uuid,
    duration: TimelineTick,
    next_action: NextAction,
    loop_range: Option<(TimelineTick, TimelineTick)>,
}

#[derive(Debug)]
pub struct PlaybackMachine {
    groups: Vec<PlanGroup>,
    mode: PlaybackMode,
    transport: TransportState,
    armed: bool,
    active_group_id: Option<Uuid>,
    live_event_id: Option<Uuid>,
    staged_event_id: Option<Uuid>,
    event_elapsed_tick: TimelineTick,
    command_ids: HashSet<String>,
    command_order: VecDeque<String>,
    last_command_sequence: u64,
    last_command_id: String,
}

impl Default for PlaybackMachine {
    fn default() -> Self {
        Self {
            groups: Vec::new(),
            mode: PlaybackMode::Edit,
            transport: TransportState::Stopped,
            armed: false,
            active_group_id: None,
            live_event_id: None,
            staged_event_id: None,
            event_elapsed_tick: TimelineTick::ZERO,
            command_ids: HashSet::new(),
            command_order: VecDeque::new(),
            last_command_sequence: 0,
            last_command_id: String::new(),
        }
    }
}

impl PlaybackMachine {
    pub fn pause_for_output_fault(&mut self) {
        if self.transport == TransportState::Playing {
            self.transport = TransportState::Paused;
        }
    }

    pub fn load_project(&mut self, project: &ZhowProject) {
        self.groups = project
            .event_groups
            .iter()
            .map(|group| PlanGroup {
                id: group.id,
                events: group
                    .events
                    .iter()
                    .map(|event| PlanEvent {
                        id: event.id,
                        duration: event.duration_tick,
                        next_action: event.next_action,
                        loop_range: event
                            .loop_range
                            .as_ref()
                            .filter(|loop_range| loop_range.enabled_by_default)
                            .map(|loop_range| (loop_range.start_tick, loop_range.end_tick)),
                    })
                    .collect(),
            })
            .collect();
        self.transport = TransportState::Stopped;
        self.live_event_id = None;
        self.event_elapsed_tick = TimelineTick::ZERO;
        self.active_group_id = self
            .groups
            .iter()
            .find(|group| !group.events.is_empty())
            .map(|group| group.id);
        self.staged_event_id = self.first_event_id();
    }

    pub fn apply(&mut self, command: PlaybackCommand) -> CommandOutcome {
        if self.command_ids.contains(&command.command_id) {
            return CommandOutcome::duplicate();
        }

        let outcome = match command.kind {
            PlaybackCommandKind::SetMode(mode) => {
                self.mode = mode;
                CommandOutcome::accepted(format!("mode set to {}", mode.as_str()))
            }
            PlaybackCommandKind::SetArmed(armed) => {
                self.armed = armed;
                CommandOutcome::accepted(if armed {
                    "outputs armed"
                } else {
                    "outputs disarmed"
                })
            }
            PlaybackCommandKind::Stage(event_id) => self.stage(event_id),
            PlaybackCommandKind::PlayEvent(event_id) => self.play_event(event_id),
            PlaybackCommandKind::Go => self.go(),
            PlaybackCommandKind::Pause => self.pause(),
            PlaybackCommandKind::Resume => self.resume(),
            PlaybackCommandKind::Stop => {
                self.stop();
                CommandOutcome::accepted("transport stopped")
            }
            PlaybackCommandKind::Previous => self.previous(),
        };

        if outcome.accepted {
            self.remember_command(command.command_id, command.sequence);
        }
        outcome
    }

    pub fn advance(&mut self, amount: TimelineTick) {
        if self.transport != TransportState::Playing || amount <= TimelineTick::ZERO {
            return;
        }

        let mut remaining = amount;
        while self.transport == TransportState::Playing && remaining > TimelineTick::ZERO {
            let Some(event) = self.live_event().cloned() else {
                self.stop();
                break;
            };
            if let Some((loop_start, loop_end)) = event.loop_range {
                let until_loop_end = loop_end - self.event_elapsed_tick;
                if remaining < until_loop_end {
                    self.event_elapsed_tick = self.event_elapsed_tick + remaining;
                    break;
                }
                remaining = remaining - until_loop_end;
                self.event_elapsed_tick = loop_start;
                continue;
            }
            let until_end = event.duration - self.event_elapsed_tick;
            if remaining < until_end {
                self.event_elapsed_tick = self.event_elapsed_tick + remaining;
                break;
            }

            remaining = remaining - until_end;
            self.event_elapsed_tick = event.duration;
            self.complete_event(event);
        }
    }

    pub fn snapshot(&self) -> PlaybackSnapshot {
        PlaybackSnapshot {
            mode: self.mode,
            transport: self.transport,
            armed: self.armed,
            active_group_id: self.active_group_id,
            live_event_id: self.live_event_id,
            staged_event_id: self.staged_event_id,
            event_elapsed_tick: self.event_elapsed_tick,
            event_duration_tick: self
                .live_event()
                .map_or(TimelineTick::ZERO, |event| event.duration),
            last_command_sequence: self.last_command_sequence,
            last_command_id: self.last_command_id.clone(),
        }
    }

    fn stage(&mut self, event_id: Uuid) -> CommandOutcome {
        let Some((group_id, _)) = self.find_event(event_id) else {
            return CommandOutcome::rejected("event does not exist in the loaded plan");
        };
        self.active_group_id = Some(group_id);
        self.staged_event_id = Some(event_id);
        CommandOutcome::accepted("event staged")
    }

    fn go(&mut self) -> CommandOutcome {
        if self.mode == PlaybackMode::Live && !self.armed {
            return CommandOutcome::rejected("arm simulated outputs before GO in Live mode");
        }
        if self.transport == TransportState::Paused {
            self.transport = TransportState::Playing;
            return CommandOutcome::accepted("playback resumed");
        }
        let Some(event_id) = self.staged_event_id.or(self.live_event_id) else {
            return CommandOutcome::rejected("no event is staged");
        };
        let Some((group_id, _)) = self.find_event(event_id) else {
            return CommandOutcome::rejected("staged event is not in the loaded plan");
        };
        self.active_group_id = Some(group_id);
        self.live_event_id = Some(event_id);
        self.event_elapsed_tick = TimelineTick::ZERO;
        self.transport = TransportState::Playing;
        self.staged_event_id = self.next_event_id(event_id);
        CommandOutcome::accepted("GO accepted")
    }

    fn play_event(&mut self, event_id: Uuid) -> CommandOutcome {
        let Some((group_id, _)) = self.find_event(event_id) else {
            return CommandOutcome::rejected("event does not exist in the loaded plan");
        };
        if self.mode == PlaybackMode::Live && !self.armed {
            return CommandOutcome::rejected("arm simulated outputs before GO in Live mode");
        }
        self.active_group_id = Some(group_id);
        self.live_event_id = Some(event_id);
        self.staged_event_id = self.next_event_id(event_id);
        self.event_elapsed_tick = TimelineTick::ZERO;
        self.transport = TransportState::Playing;
        CommandOutcome::accepted("event playback started")
    }

    fn pause(&mut self) -> CommandOutcome {
        if self.transport != TransportState::Playing {
            return CommandOutcome::rejected("transport is not playing");
        }
        self.transport = TransportState::Paused;
        CommandOutcome::accepted("playback paused")
    }

    fn resume(&mut self) -> CommandOutcome {
        if self.transport != TransportState::Paused {
            return CommandOutcome::rejected("transport is not paused");
        }
        self.transport = TransportState::Playing;
        CommandOutcome::accepted("playback resumed")
    }

    fn previous(&mut self) -> CommandOutcome {
        let reference = self.staged_event_id.or(self.live_event_id);
        let Some(reference) = reference else {
            return CommandOutcome::rejected("no event is available");
        };
        let event_id = self.previous_event_id(reference).unwrap_or(reference);
        self.stage(event_id)
    }

    fn complete_event(&mut self, event: PlanEvent) {
        match event.next_action {
            NextAction::AutoAdvance => {
                if let Some(next) = self.next_event_id(event.id) {
                    self.live_event_id = Some(next);
                    self.staged_event_id = self.next_event_id(next);
                    self.event_elapsed_tick = TimelineTick::ZERO;
                } else {
                    self.stop();
                }
            }
            NextAction::WaitForGo => {
                self.transport = TransportState::Waiting;
                self.staged_event_id = self.next_event_id(event.id);
            }
            NextAction::LoopEvent => {
                self.event_elapsed_tick = TimelineTick::ZERO;
                self.staged_event_id = self.next_event_id(event.id);
            }
            NextAction::Stop => self.stop(),
        }
    }

    fn stop(&mut self) {
        if let Some(live) = self.live_event_id {
            self.staged_event_id = Some(live);
        }
        self.transport = TransportState::Stopped;
        self.live_event_id = None;
        self.event_elapsed_tick = TimelineTick::ZERO;
    }

    fn first_event_id(&self) -> Option<Uuid> {
        self.groups
            .iter()
            .flat_map(|group| &group.events)
            .next()
            .map(|event| event.id)
    }

    fn live_event(&self) -> Option<&PlanEvent> {
        self.live_event_id
            .and_then(|event_id| self.find_event(event_id).map(|(_, event)| event))
    }

    fn find_event(&self, event_id: Uuid) -> Option<(Uuid, &PlanEvent)> {
        self.groups.iter().find_map(|group| {
            group
                .events
                .iter()
                .find(|event| event.id == event_id)
                .map(|event| (group.id, event))
        })
    }

    fn event_position(&self, event_id: Uuid) -> Option<(usize, usize)> {
        self.groups
            .iter()
            .enumerate()
            .find_map(|(group_index, group)| {
                group
                    .events
                    .iter()
                    .position(|event| event.id == event_id)
                    .map(|event_index| (group_index, event_index))
            })
    }

    fn next_event_id(&self, event_id: Uuid) -> Option<Uuid> {
        let (group_index, event_index) = self.event_position(event_id)?;
        self.groups[group_index]
            .events
            .get(event_index + 1)
            .or_else(|| {
                self.groups
                    .iter()
                    .skip(group_index + 1)
                    .find_map(|group| group.events.first())
            })
            .map(|event| event.id)
    }

    fn previous_event_id(&self, event_id: Uuid) -> Option<Uuid> {
        let (group_index, event_index) = self.event_position(event_id)?;
        if event_index > 0 {
            return self.groups[group_index]
                .events
                .get(event_index - 1)
                .map(|event| event.id);
        }
        self.groups[..group_index]
            .iter()
            .rev()
            .find_map(|group| group.events.last())
            .map(|event| event.id)
    }

    fn remember_command(&mut self, command_id: String, sequence: u64) {
        self.last_command_sequence = sequence;
        self.last_command_id.clone_from(&command_id);
        self.command_ids.insert(command_id.clone());
        self.command_order.push_back(command_id);
        if self.command_order.len() > COMMAND_HISTORY_LIMIT
            && let Some(expired) = self.command_order.pop_front()
        {
            self.command_ids.remove(&expired);
        }
    }
}

#[cfg(test)]
mod tests {
    use zhow_domain::{
        Canvas, EventGroup, LoopExitQuantization, LoopRange, PlaybackEvent, ProjectMeta,
        ProjectSettings,
    };
    use zhow_timebase::{FrameRate, PROJECT_TICKS_PER_SECOND};

    use super::*;

    fn event(name: &str, next_action: NextAction) -> PlaybackEvent {
        PlaybackEvent {
            id: Uuid::new_v4(),
            name: name.into(),
            duration_tick: TimelineTick::new(PROJECT_TICKS_PER_SECOND),
            next_action,
            tracks: Vec::new(),
            markers: Vec::new(),
            loop_range: None,
        }
    }

    fn project(events: Vec<PlaybackEvent>) -> ZhowProject {
        ZhowProject {
            schema_version: 2,
            project_id: Uuid::new_v4(),
            meta: ProjectMeta {
                title: "Test".into(),
                description: None,
                created_at: "2026-01-01T00:00:00Z".into(),
                modified_at: "2026-01-01T00:00:00Z".into(),
                app_version: "0.1.0".into(),
                frame_rate: FrameRate::new(60_000, 1_000, false).expect("rate"),
                sample_rate: 48_000,
                canvas: Canvas {
                    width: 1920,
                    height: 1080,
                },
            },
            settings: ProjectSettings {
                master_volume: 1.0,
                master_opacity: 1.0,
                master_dimmer: 1.0,
            },
            assets: Vec::new(),
            asset_bins: Vec::new(),
            event_groups: vec![EventGroup {
                id: Uuid::new_v4(),
                name: "Show".into(),
                color: "#42c9bb".into(),
                events,
            }],
        }
    }

    fn command(sequence: u64, kind: PlaybackCommandKind) -> PlaybackCommand {
        PlaybackCommand {
            command_id: format!("command-{sequence}"),
            sequence,
            kind,
        }
    }

    #[test]
    fn duplicate_go_is_applied_once() {
        let first = event("First", NextAction::WaitForGo);
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![first.clone()]));
        let go = command(1, PlaybackCommandKind::Go);

        assert!(machine.apply(go.clone()).accepted);
        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND / 2));
        assert!(machine.apply(go).duplicate);
        assert_eq!(
            machine.snapshot().event_elapsed_tick,
            TimelineTick::new(PROJECT_TICKS_PER_SECOND / 2)
        );
    }

    #[test]
    fn play_event_atomically_starts_the_requested_event() {
        let first = event("First", NextAction::WaitForGo);
        let second = event("Second", NextAction::Stop);
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![first, second.clone()]));

        let outcome = machine.apply(command(1, PlaybackCommandKind::PlayEvent(second.id)));
        let snapshot = machine.snapshot();

        assert!(outcome.accepted);
        assert_eq!(snapshot.live_event_id, Some(second.id));
        assert_eq!(snapshot.transport, TransportState::Playing);
        assert_eq!(snapshot.event_elapsed_tick, TimelineTick::ZERO);
    }

    #[test]
    fn staging_does_not_move_live_playhead() {
        let first = event("First", NextAction::WaitForGo);
        let second = event("Second", NextAction::Stop);
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![first.clone(), second.clone()]));
        machine.apply(command(1, PlaybackCommandKind::Go));
        machine.apply(command(2, PlaybackCommandKind::Stage(second.id)));

        let snapshot = machine.snapshot();
        assert_eq!(snapshot.live_event_id, Some(first.id));
        assert_eq!(snapshot.staged_event_id, Some(second.id));
    }

    #[test]
    fn next_actions_are_deterministic() {
        let auto = event("Auto", NextAction::AutoAdvance);
        let wait = event("Wait", NextAction::WaitForGo);
        let looping = event("Loop", NextAction::LoopEvent);
        let stop = event("Stop", NextAction::Stop);
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![
            auto.clone(),
            wait.clone(),
            looping.clone(),
            stop,
        ]));

        machine.apply(command(1, PlaybackCommandKind::Go));
        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND));
        assert_eq!(machine.snapshot().live_event_id, Some(wait.id));

        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND));
        assert_eq!(machine.snapshot().transport, TransportState::Waiting);

        machine.apply(command(2, PlaybackCommandKind::Go));
        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND));
        assert_eq!(machine.snapshot().live_event_id, Some(looping.id));
        assert_eq!(machine.snapshot().transport, TransportState::Playing);

        machine.apply(command(
            3,
            PlaybackCommandKind::Stage(machine.next_event_id(looping.id).expect("stop event")),
        ));
        machine.apply(command(4, PlaybackCommandKind::Go));
        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND));
        assert_eq!(machine.snapshot().transport, TransportState::Stopped);
    }

    #[test]
    fn live_go_requires_armed_outputs() {
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![event("First", NextAction::Stop)]));
        machine.apply(command(1, PlaybackCommandKind::SetMode(PlaybackMode::Live)));

        assert!(!machine.apply(command(2, PlaybackCommandKind::Go)).accepted);
        machine.apply(command(3, PlaybackCommandKind::SetArmed(true)));
        assert!(machine.apply(command(4, PlaybackCommandKind::Go)).accepted);
    }

    #[test]
    fn enabled_loop_range_wraps_at_the_authored_boundary() {
        let mut looping = event("Loop range", NextAction::Stop);
        looping.loop_range = Some(LoopRange {
            start_tick: TimelineTick::new(PROJECT_TICKS_PER_SECOND / 4),
            end_tick: TimelineTick::new(PROJECT_TICKS_PER_SECOND / 2),
            enabled_by_default: true,
            exit_quantization: LoopExitQuantization::Immediate,
        });
        let mut machine = PlaybackMachine::default();
        machine.load_project(&project(vec![looping]));
        machine.apply(command(1, PlaybackCommandKind::Go));
        machine.advance(TimelineTick::new(PROJECT_TICKS_PER_SECOND * 3 / 4));

        assert_eq!(
            machine.snapshot().event_elapsed_tick,
            TimelineTick::new(PROJECT_TICKS_PER_SECOND / 4)
        );
        assert_eq!(machine.snapshot().transport, TransportState::Playing);
    }
}
