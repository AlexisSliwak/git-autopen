use super::Build::{Offered, Original};
use super::*;
use std::cell::{Cell, RefCell};

struct App {
    active: Cell<Option<Build>>,
    result: Option<Build>,
    reported: bool,
    boots: bool,
    restore: bool,
    installed: RefCell<Vec<Build>>,
    launched: RefCell<Vec<Build>>,
}

impl Default for App {
    fn default() -> Self {
        Self {
            active: Cell::new(Some(Original)),
            result: Some(Offered),
            reported: true,
            boots: true,
            restore: true,
            installed: RefCell::default(),
            launched: RefCell::default(),
        }
    }
}

impl Replacement for App {
    fn active(&self, build: Build) -> bool {
        self.active.get() == Some(build)
    }

    fn install(&self, build: Build) -> bool {
        self.installed.borrow_mut().push(build);
        if build == Offered {
            self.active.set(self.result);
            self.reported
        } else {
            self.active.set(self.restore.then_some(Original));
            self.restore
        }
    }

    fn start(&self, build: Build) -> bool {
        assert_eq!(self.active.get(), Some(build));
        self.launched.borrow_mut().push(build);
        build == Original || self.boots
    }
}

#[test]
fn successful_replacement_is_not_repeated_even_if_the_acknowledgment_was_lost() {
    for reported in [true, false] {
        let app = App {
            reported,
            ..App::default()
        };
        assert!(replace(&app));
        assert_eq!(*app.installed.borrow(), [Offered]);
        assert_eq!(*app.launched.borrow(), [Offered]);
    }
}

#[test]
fn a_changed_installation_is_never_overwritten() {
    for active in [Some(Offered), None] {
        let app = App {
            active: Cell::new(active),
            ..App::default()
        };
        assert!(!replace(&app));
        assert!(app.installed.borrow().is_empty());
        assert!(app.launched.borrow().is_empty());
    }
}

#[test]
fn denied_authorization_reopens_the_intact_original_without_requesting_another_install() {
    let app = App {
        reported: false,
        result: Some(Original),
        ..App::default()
    };
    assert!(replace(&app));
    assert_eq!(*app.installed.borrow(), [Offered]);
    assert_eq!(*app.launched.borrow(), [Original]);
}

#[test]
fn incomplete_install_and_bad_startup_both_restore_the_previous_package() {
    for (result, reported) in [(None, false), (None, true), (Some(Offered), true)] {
        let app = App {
            result,
            reported,
            boots: false,
            ..App::default()
        };
        assert!(replace(&app));
        assert_eq!(*app.installed.borrow(), [Offered, Original]);
        assert_eq!(app.active.get(), Some(Original));
        assert_eq!(app.launched.borrow().last(), Some(&Original));
    }
}

#[test]
fn a_failed_recovery_is_reported_without_a_loop_or_an_unverified_launch() {
    let app = App {
        result: None,
        restore: false,
        ..App::default()
    };
    assert!(!replace(&app));
    assert_eq!(*app.installed.borrow(), [Offered, Original]);
    assert!(app.launched.borrow().is_empty());
}

#[test]
fn package_verification_requires_the_exact_nonempty_regular_file() {
    let file = crate::process::PublicFile::create(b"public test data").unwrap();
    let package = Package {
        file: file.0.clone(),
        version: "1.2.3".into(),
        hash: digest(&file.0).unwrap(),
    };
    package.verify().unwrap();
    fs::write(&file.0, b"public test Data").unwrap();
    assert!(package.verify().is_err());
    fs::write(&file.0, []).unwrap();
    assert!(digest(&file.0).is_err());
    assert!(digest(file.0.parent().unwrap()).is_err());
    drop(file);
    assert!(package.verify().is_err());
}
