use std::path::Path;

pub struct Variable {
    pub name: String,
    pub value: String,
    pub line: u32,
}

/// Reads the `KEY=VALUE` lines of an env file. A missing or unreadable file gives no variable: Compose
/// has already reported the files it requires.
pub fn read(path: &Path) -> Vec<Variable> {
    std::fs::read_to_string(path).map_or_else(|_| Vec::new(), |text| parse(&text))
}

fn parse(text: &str) -> Vec<Variable> {
    text.lines()
        .zip(1..)
        .filter_map(|(line, number)| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let line = line.strip_prefix("export ").unwrap_or(line);
            let (name, value) = line.split_once('=')?;
            Some(Variable {
                name: name.trim().to_owned(),
                value: unquote(value.trim()),
                line: number,
            })
        })
        .collect()
}

fn unquote(value: &str) -> String {
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|rest| rest.split(quote).next())
        {
            return inner.to_owned();
        }
    }
    match value.split_once(" #") {
        Some((value, _comment)) => value.trim_end().to_owned(),
        None => value.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_values_with_their_line() {
        let text = "# comment\n\nA=1\nexport B = two\nC=\"quoted # kept\"\nD=bare # dropped\n";
        let variables: Vec<_> = parse(text)
            .into_iter()
            .map(|variable| (variable.name, variable.value, variable.line))
            .collect();
        assert_eq!(
            variables,
            [
                ("A".into(), "1".into(), 3),
                ("B".into(), "two".into(), 4),
                ("C".into(), "quoted # kept".into(), 5),
                ("D".into(), "bare".into(), 6),
            ]
        );
    }
}
