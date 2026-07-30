use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayDescriptor {
    pub stable_id: String,
    pub name: String,
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: u32,
    pub height: u32,
    pub refresh_millihertz: u32,
    pub is_operator_display: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputMatchRule {
    pub stable_id: String,
    pub expected_name: String,
    pub expected_width: u32,
    pub expected_height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputMatch<'a> {
    Exact(&'a DisplayDescriptor),
    Recovered(&'a DisplayDescriptor),
    Missing,
}

pub fn match_output<'a>(
    rule: &OutputMatchRule,
    displays: &'a [DisplayDescriptor],
) -> OutputMatch<'a> {
    if let Some(display) = displays
        .iter()
        .find(|display| display.stable_id == rule.stable_id && !display.is_operator_display)
    {
        return OutputMatch::Exact(display);
    }
    let mut candidates = displays.iter().filter(|display| {
        !display.is_operator_display
            && display.name == rule.expected_name
            && display.width == rule.expected_width
            && display.height == rule.expected_height
    });
    match (candidates.next(), candidates.next()) {
        (Some(display), None) => OutputMatch::Recovered(display),
        _ => OutputMatch::Missing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn display(id: &str, operator: bool) -> DisplayDescriptor {
        DisplayDescriptor {
            stable_id: id.into(),
            name: "Projector".into(),
            origin_x: 0,
            origin_y: 0,
            width: 1920,
            height: 1080,
            refresh_millihertz: 60_000,
            is_operator_display: operator,
        }
    }

    #[test]
    fn never_falls_back_to_operator_display() {
        let displays = [display("operator", true)];
        let rule = OutputMatchRule {
            stable_id: "stage".into(),
            expected_name: "Projector".into(),
            expected_width: 1920,
            expected_height: 1080,
        };
        assert_eq!(match_output(&rule, &displays), OutputMatch::Missing);
    }

    #[test]
    fn recovers_only_an_unambiguous_non_operator_match() {
        let stage = display("new-stage-id", false);
        let displays = [display("operator", true), stage.clone()];
        let rule = OutputMatchRule {
            stable_id: "old-stage-id".into(),
            expected_name: "Projector".into(),
            expected_width: 1920,
            expected_height: 1080,
        };
        assert_eq!(
            match_output(&rule, &displays),
            OutputMatch::Recovered(&stage)
        );
    }
}
