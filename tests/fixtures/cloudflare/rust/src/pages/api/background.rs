use crate::router::{Context, Result, context, wait_until};
use std::{cell::RefCell, time::Duration};
use worker::{Delay, Response};

thread_local! {
    static DONE: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

pub async fn get(_: Context) -> Result {
    Ok(DONE.with_borrow(|done| Response::from_json(done))?)
}

pub async fn post(_: Context) -> Result {
    wait_until(async {
        Delay::from(Duration::from_millis(300)).await;
        DONE.with_borrow_mut(|done| done.push(context().query("q").unwrap_or_default()));
    });
    Ok(Response::empty()?.with_status(202))
}
