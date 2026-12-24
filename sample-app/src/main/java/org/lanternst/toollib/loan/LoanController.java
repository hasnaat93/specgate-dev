package org.lanternst.toollib.loan;

import java.util.List;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/loans")
public class LoanController {

    public record BorrowRequest(@NotNull Long memberId, @NotNull Long toolId) {
    }

    private final LoanService service;

    public LoanController(LoanService service) {
        this.service = service;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Loan borrow(@Valid @RequestBody BorrowRequest request) {
        return service.borrow(request.memberId(), request.toolId());
    }

    @PostMapping("/{id}/return")
    public Loan giveBack(@PathVariable long id) {
        return service.giveBack(id);
    }

    @GetMapping
    public List<Loan> list(@RequestParam(required = false) Long memberId) {
        return service.list(memberId);
    }
}
