use serde_json::{json, Value};

pub type Targets = Vec<(u32, String)>;

pub fn targets(cards: &[Value]) -> Targets {
    let mut ids = cards
        .iter()
        .filter_map(|c| {
            let id = u32::try_from(c["id"].as_u64()?).ok()?;
            let status = c["health"].as_str()?;
            (!status.is_empty() && status != "OK").then(|| (id, status.to_owned()))
        })
        .take(32)
        .collect::<Targets>();
    ids.sort_unstable();
    ids
}

// Only decimal card IDs enter the script. Bound both each read and the batch.
pub fn script(wanted: &Targets) -> String {
    let ids = wanted
        .iter()
        .map(|(id, _)| id.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        r#"exec 2>/dev/null
SECONDS=0
for id in {ids}; do
    (( SECONDS < 8 )) || break
    printf '\n::NPU %s\n' "$id"
    timeout -k 0.25s 1.5s npu-smi info -t health -i "$id" || continue
    printf '\n'
    timeout -k 0.25s 1s npu-smi info -t current-fault-event -i "$id"
done
exit 0
"#
    )
}

fn code(s: &str) -> Option<String> {
    let hex = s
        .strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .unwrap_or(s);
    let number = u32::from_str_radix(hex, 16).ok()?;
    (number != 0).then(|| format!("0x{number:08X}"))
}

// Accept only fields from the same NPU and health state as the fast sample.
// Some drivers don't support current-fault-event. Health codes still stand.
pub fn parse(output: &str, wanted: &Targets, at: u128) -> Value {
    let mut cards = json!({});
    for block in output.split("::NPU ").skip(1) {
        let mut lines = block.lines();
        let Some(id) = lines.next().and_then(|s| s.trim().parse::<u32>().ok()) else {
            continue;
        };
        let Some((_, status)) = wanted.iter().find(|(i, _)| *i == id) else {
            continue;
        };
        let mut reported = None;
        let mut health = "";
        let mut errors: Vec<Value> = vec![];
        let mut current = None;
        for line in lines {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim();
            match key.trim() {
                "NPU ID" => reported = value.parse::<u32>().ok(),
                "Health Status" => health = value,
                "Error Code" => {
                    current = code(value).filter(|_| errors.len() < 16).map(|id| {
                        errors.push(json!({"code":id}));
                        errors.len() - 1
                    });
                }
                "Error Information" => {
                    if let Some(i) = current.take() {
                        errors[i]["info"] = json!(value.chars().take(320).collect::<String>());
                    }
                }
                "Fault Event Information" => {
                    let field =
                        |key: &str| value.split(',').find_map(|s| s.trim().strip_prefix(key));
                    if let (Some(event), Some(level)) = (
                        field("event id=").and_then(code),
                        field("severity=").and_then(|s| s.parse::<u8>().ok()),
                    ) {
                        if let Some(f) = errors.iter_mut().find(|f| f["code"] == event) {
                            f["severity"] = json!(level);
                        }
                    }
                }
                _ => {}
            }
        }
        if reported == Some(id) && health == status && !errors.is_empty() {
            cards[id.to_string()] = Value::Array(errors);
        }
    }
    json!({"at":at,"cards":cards})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_unhealthy_numeric_cards_need_a_probe() {
        let ok = json!({"id":1, "health":"OK"});
        assert!(targets(std::slice::from_ref(&ok)).is_empty());
        assert_eq!(
            targets(&[
                ok,
                json!({"id":6,"health":"Alarm"}),
                json!({"id":"unknown","health":"Alarm"})
            ]),
            vec![(6, "Alarm".into())]
        );
    }

    #[test]
    fn keep_driver_messages_and_match_event_severity_by_code() {
        let out = "::NPU 6
NPU ID : 6
Health Status : Alarm
Error Code : A1234567
Error Information : node type=Demo, sensor type=RAS, event state=input error
Error Code : 0xB1234567
Error Information : link: signal lost
Fault Event Information : event id=0xb1234567, severity=2, node id=0
Fault Event Information : event id=0xA1234567, severity=1
::NPU 7
NPU ID : 7
Health Status : Warning
Error Code : 12345678
Other data : ignore me";
        let expected = json!({"at":123, "cards":{
            "6":[{"code":"0xA1234567","info":"node type=Demo, sensor type=RAS, event state=input error","severity":1},
                 {"code":"0xB1234567","info":"link: signal lost","severity":2}],
            "7":[{"code":"0x12345678"}]
        }});
        assert_eq!(
            parse(out, &vec![(6, "Alarm".into()), (7, "Warning".into())], 123),
            expected
        );
    }

    #[test]
    fn reject_changed_or_missing_status_and_unrelated_card_ids() {
        let out = "::NPU 3\nNPU ID : 4\nHealth Status : Alarm\nError Code : 12345678
::NPU 4\nNPU ID : 4\nHealth Status : OK\nError Code : 00000000
::NPU 5\nThis command must input card id.
::NPU 6\nNPU ID : 6\nHealth Status : Alarm\nError Code : A0001234";
        let value = parse(
            out,
            &vec![
                (3, "Alarm".into()),
                (4, "Alarm".into()),
                (5, "Alarm".into()),
            ],
            123,
        );
        assert_eq!(value, json!({"at":123,"cards":{}}));
    }
}
