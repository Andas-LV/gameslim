//! Valve's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf).

#[derive(Debug, Default, PartialEq)]
pub struct Vdf {
    pub entries: Vec<(String, Value)>,
}

#[derive(Debug, PartialEq)]
pub enum Value {
    Text(String),
    Map(Vdf),
}

impl Vdf {
    fn get(&self, key: &str) -> Option<&Value> {
        self.entries.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v)
    }
    pub fn text(&self, key: &str) -> Option<&str> {
        match self.get(key)? {
            Value::Text(t) => Some(t),
            Value::Map(_) => None,
        }
    }
    pub fn map(&self, key: &str) -> Option<&Vdf> {
        match self.get(key)? {
            Value::Map(m) => Some(m),
            Value::Text(_) => None,
        }
    }
}

enum Token {
    Text(String),
    Open,
    Close,
}

fn tokens(input: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' => out.push(Token::Open),
            '}' => out.push(Token::Close),
            '/' if chars.peek() == Some(&'/') => while chars.next().is_some_and(|c| c != '\n') {},
            '"' => {
                let mut text = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => match chars.next() {
                            Some('n') => text.push('\n'),
                            Some('t') => text.push('\t'),
                            Some(c) => text.push(c),
                            None => break,
                        },
                        c => text.push(c),
                    }
                }
                out.push(Token::Text(text));
            }
            _ => {}
        }
    }
    out
}

pub fn parse(input: &str) -> Vdf {
    let mut stack = vec![(String::new(), Vdf::default())];
    let mut key: Option<String> = None;
    for token in tokens(input) {
        match token {
            Token::Text(t) => match key.take() {
                None => key = Some(t),
                Some(k) => stack.last_mut().unwrap().1.entries.push((k, Value::Text(t))),
            },
            Token::Open => stack.push((key.take().unwrap_or_default(), Vdf::default())),
            Token::Close => {
                key = None;
                if stack.len() > 1 {
                    let (name, map) = stack.pop().unwrap();
                    stack.last_mut().unwrap().1.entries.push((name, Value::Map(map)));
                }
            }
        }
    }
    // A truncated file still yields what was read.
    while stack.len() > 1 {
        let (name, map) = stack.pop().unwrap();
        stack.last_mut().unwrap().1.entries.push((name, Value::Map(map)));
    }
    stack.pop().unwrap().1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unescapes_windows_paths() {
        let v = parse(r#""libraryfolders" { "0" { "path" "G:\\Program Files\\Steam" } } // end"#);
        assert_eq!(v.map("LibraryFolders").unwrap().map("0").unwrap().text("path"), Some(r"G:\Program Files\Steam"));
    }

    #[test]
    fn survives_damaged_files() {
        assert_eq!(parse(r#""A" { "k" "v" "#).map("a").unwrap().text("k"), Some("v"));
        assert_eq!(parse("}}{").entries.len(), 1);
    }
}
